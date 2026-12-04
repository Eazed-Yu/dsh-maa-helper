// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'

export { extractZipSafe } from './zip.js'
import {
  DOWNLOAD_HOST_ALLOWLIST,
  GAME_OFFICIAL_CN_DOWNLOAD_URL,
  MAA_RELEASE_MANIFEST_FALLBACK_URL,
  MAA_RELEASE_MANIFEST_URL,
  MUMU_DOWNLOAD_URL,
} from './constants.js'
import { helperError } from './errors.js'
import { ensureDir, pathExists, sleep } from './util.js'

export function validateDownloadUrl(rawUrl, { allowHosts = DOWNLOAD_HOST_ALLOWLIST } = {}) {
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    throw helperError('DOWNLOAD_URL_INVALID', '下载地址无效', { url: String(rawUrl) })
  }
  if (url.protocol !== 'https:') {
    throw helperError('DOWNLOAD_URL_INSECURE', '只允许 HTTPS 下载地址', { url: url.href })
  }
  if (url.username || url.password) {
    throw helperError('DOWNLOAD_URL_CREDENTIALS', '下载地址不能包含用户名或密码', { url: url.href })
  }
  if (url.port && url.port !== '443') {
    throw helperError('DOWNLOAD_URL_PORT', '下载地址端口不在允许范围内', { url: url.href })
  }
  const host = url.hostname.toLowerCase()
  if (!allowHosts.has(host)) {
    throw helperError('DOWNLOAD_HOST_BLOCKED', `下载来源不在白名单：${host}`, { url: url.href })
  }
  return url
}

/**
 * Fetch with manual redirect handling so every hop is checked against the
 * download allowlist. DSH installs the process-level proxy dispatcher before
 * plugins load, so plain fetch() follows the user's proxy environment policy.
 */
export async function safeFetch(rawUrl, options = {}) {
  const allowHosts = options.allowHosts ?? DOWNLOAD_HOST_ALLOWLIST
  let url = validateDownloadUrl(rawUrl, { allowHosts })
  const headers = new Headers(options.headers ?? {})
  const signal = options.signal
  for (let redirect = 0; redirect <= 10; redirect += 1) {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    let response
    let lastError
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        response = await fetch(url, {
          method: options.method ?? 'GET',
          headers,
          body: options.body,
          signal,
          redirect: 'manual',
        })
        if (response.status < 500 || attempt === 2) break
        await response.body?.cancel?.().catch?.(() => {})
      } catch (error) {
        lastError = error
        if (signal?.aborted) throw error
      }
      await sleep(600 * (attempt + 1), signal)
    }
    if (!response) {
      throw helperError('DOWNLOAD_NETWORK_ERROR', '网络请求失败，已重试 3 次', {
        url: url.href,
        cause: lastError?.cause?.message ?? lastError?.message ?? String(lastError),
      }, lastError ? { cause: lastError } : undefined)
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel?.().catch?.(() => {})
      if (!location) throw helperError('DOWNLOAD_REDIRECT_MISSING', '下载响应缺少跳转地址', { url: url.href })
      url = validateDownloadUrl(new URL(location, url).href, { allowHosts })
      continue
    }
    return { response, finalUrl: url.href }
  }
  throw helperError('DOWNLOAD_REDIRECT_LIMIT', '下载重定向次数过多', { url: rawUrl })
}

export async function readJsonUrl(url, options = {}) {
  const { response, finalUrl } = await safeFetch(url, {
    ...options,
    headers: { Accept: 'application/json', 'User-Agent': 'dsh-maa-helper/0.1.0', ...(options.headers ?? {}) },
  })
  if (!response.ok) {
    throw helperError('DOWNLOAD_HTTP_ERROR', `HTTP ${response.status}`, { url: finalUrl })
  }
  const text = await response.text()
  try {
    return { json: JSON.parse(text), finalUrl, text }
  } catch (error) {
    throw helperError('DOWNLOAD_BAD_JSON', '下载内容不是有效 JSON', {
      url: finalUrl,
      preview: text.slice(0, 500),
    }, { cause: error })
  }
}

export function parseContentDispositionFilename(header) {
  if (!header) return null
  const star = header.match(/filename\*=UTF-8''([^;]+)/i)
  if (star) {
    try { return decodeURIComponent(star[1]) } catch {}
  }
  const quoted = header.match(/filename="([^"]+)"/i)
  if (quoted) return quoted[1]
  const plain = header.match(/filename=([^;]+)/i)
  return plain ? plain[1].trim() : null
}

export async function probeDownload(url, { signal, headers = {}, allowHosts } = {}) {
  const requestHeaders = new Headers(headers)
  requestHeaders.set('Range', 'bytes=0-0')
  requestHeaders.set('Accept', '*/*')
  requestHeaders.set('User-Agent', 'dsh-maa-helper/0.1.0')
  const { response, finalUrl } = await safeFetch(url, { signal, headers: requestHeaders, allowHosts })
  const contentRange = response.headers.get('content-range')
  let size = null
  if (contentRange) {
    const match = contentRange.match(/\/(\d+)$/)
    if (match) size = Number(match[1])
  }
  if (!size) {
    const length = response.headers.get('content-length')
    if (length && response.status === 200) size = Number(length)
  }
  const result = {
    finalUrl,
    status: response.status,
    size: Number.isFinite(size) ? size : null,
    contentType: response.headers.get('content-type'),
    etag: response.headers.get('etag'),
    lastModified: response.headers.get('last-modified'),
    filename: parseContentDispositionFilename(response.headers.get('content-disposition'))
      ?? decodeURIComponent(path.basename(new URL(finalUrl).pathname)),
  }
  await response.body?.cancel?.().catch?.(() => {})
  return result
}

export async function sha256File(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function progressTicker(onProgress) {
  let lastAt = 0
  let lastBytes = 0
  return (state, force = false) => {
    const now = Date.now()
    if (!force && now - lastAt < 400 && state.downloaded !== state.total) return
    const elapsed = Math.max((now - lastAt) / 1000, 0.001)
    const rate = state.downloaded > lastBytes ? (state.downloaded - lastBytes) / elapsed : 0
    lastAt = now
    lastBytes = state.downloaded
    onProgress?.({ ...state, rate })
  }
}

/**
 * Download with an optional resumable `.part` file. The caller supplies the
 * expected size and receives a SHA-256 digest; no install code consumes the
 * file until size/integrity checks complete.
 */
export async function downloadFile(url, destination, {
  signal,
  expectedSize = null,
  maxBytes = 8 * 1024 ** 3,
  headers = {},
  allowHosts,
  resume = true,
  onProgress,
} = {}) {
  await ensureDir(path.dirname(destination))
  if (expectedSize) {
    try {
      const completed = await fs.stat(destination)
      if (completed.size === expectedSize) {
        const sha256 = await sha256File(destination)
        onProgress?.({ phase: 'download-complete', downloaded: completed.size, total: completed.size, url, cached: true })
        return { path: destination, bytes: completed.size, sha256 }
      }
    } catch {}
  }
  const partial = `${destination}.part`
  let existing = 0
  if (resume) {
    try { existing = (await fs.stat(partial)).size } catch {}
  }
  if (expectedSize && existing > expectedSize) {
    await fs.rm(partial, { force: true })
    existing = 0
  }
  if (expectedSize && existing === expectedSize) {
    await fs.rename(partial, destination)
  }

  if (!(expectedSize && existing === expectedSize)) {
    const requestHeaders = new Headers(headers)
    requestHeaders.set('Accept', '*/*')
    requestHeaders.set('User-Agent', 'dsh-maa-helper/0.1.0')
    if (existing > 0) requestHeaders.set('Range', `bytes=${existing}-`)
    const { response, finalUrl } = await safeFetch(url, { signal, headers: requestHeaders, allowHosts })
    if (!response.ok) {
      throw helperError('DOWNLOAD_HTTP_ERROR', `下载失败：HTTP ${response.status}`, { url: finalUrl })
    }
    if (existing > 0 && response.status !== 206) existing = 0
    const contentLength = Number(response.headers.get('content-length') ?? 0)
    const total = expectedSize ?? (contentLength ? existing + contentLength : null)
    if (total && total > maxBytes) {
      await response.body?.cancel?.().catch?.(() => {})
      throw helperError('DOWNLOAD_TOO_LARGE', '下载文件超过允许的大小', { total, maxBytes, url: finalUrl })
    }
    const handle = await fs.open(partial, existing > 0 ? 'a' : 'w')
    let downloaded = existing
    const tick = progressTicker(onProgress)
    tick({ phase: 'download', downloaded, total, url: finalUrl }, true)
    try {
      if (!response.body) throw helperError('DOWNLOAD_EMPTY_BODY', '下载响应没有内容')
      const body = typeof response.body.getReader === 'function'
        ? Readable.fromWeb(response.body)
        : response.body
      for await (const chunk of body) {
        if (signal?.aborted) throw signal.reason ?? new Error('aborted')
        const buffer = Buffer.from(chunk)
        downloaded += buffer.length
        if (downloaded > maxBytes) {
          throw helperError('DOWNLOAD_TOO_LARGE', '下载文件超过允许的大小', { downloaded, maxBytes, url: finalUrl })
        }
        await handle.write(buffer)
        tick({ phase: 'download', downloaded, total, url: finalUrl })
      }
      await handle.sync()
    } catch (error) {
      await handle.close().catch(() => {})
      throw error
    }
    await handle.close()
    const finalSize = (await fs.stat(partial)).size
    if (total && finalSize !== total) {
      throw helperError('DOWNLOAD_SIZE_MISMATCH', '下载文件大小与服务器声明不一致', {
        expected: total,
        actual: finalSize,
        url: finalUrl,
        partial,
      })
    }
    await fs.rename(partial, destination)
    onProgress?.({ phase: 'download-complete', downloaded: finalSize, total: finalSize, url: finalUrl })
  }

  const stat = await fs.stat(destination)
  if (expectedSize && stat.size !== expectedSize) {
    throw helperError('DOWNLOAD_SIZE_MISMATCH', '下载文件大小与预期不一致', {
      expected: expectedSize,
      actual: stat.size,
      destination,
    })
  }
  const sha256 = await sha256File(destination)
  return {
    path: destination,
    bytes: stat.size,
    sha256,
  }
}

export function selectMaaReleaseAsset(manifest, { platform = 'win-x64' } = {}) {
  const assets = manifest?.details?.assets
  if (!Array.isArray(assets)) {
    throw helperError('MAA_MANIFEST_ASSETS_MISSING', 'MAA 版本清单缺少 assets')
  }
  const suffix = `-${platform}.zip`
  const version = String(manifest?.version ?? manifest?.details?.tag_name ?? '')
  const candidates = assets.filter(asset => typeof asset?.name === 'string' && asset.name.endsWith(suffix))
  const exact = version ? candidates.find(asset => asset.name === `MAA-${version}-win-x64.zip`) : null
  const asset = exact ?? candidates[0]
  if (!asset) {
    throw helperError('MAA_ASSET_NOT_FOUND', `未找到 Windows x64 安装包`, {
      version,
      available: assets.map(asset => asset?.name).filter(Boolean),
    })
  }
  return {
    version,
    name: asset.name,
    size: Number.isFinite(Number(asset.size)) ? Number(asset.size) : null,
    url: asset.browser_download_url,
    mirrors: Array.isArray(asset.mirrors) ? asset.mirrors.filter(item => typeof item === 'string') : [],
    sha256: normalizeDigest(asset),
  }
}

function normalizeDigest(asset) {
  const digest = typeof asset?.digest === 'string' ? asset.digest : null
  if (digest?.startsWith('sha256:')) {
    const value = digest.slice('sha256:'.length)
    return /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : null
  }
  const direct = asset?.sha256 ?? asset?.sha256sum
  return typeof direct === 'string' && /^[a-f0-9]{64}$/i.test(direct) ? direct.toLowerCase() : null
}

export async function getMaaReleaseInfo({ signal, allowThirdPartyMirrors = false } = {}) {
  let response
  let manifestUrl = MAA_RELEASE_MANIFEST_URL
  try {
    response = await readJsonUrl(manifestUrl, { signal })
  } catch (error) {
    manifestUrl = MAA_RELEASE_MANIFEST_FALLBACK_URL
    response = await readJsonUrl(manifestUrl, { signal })
  }
  const asset = selectMaaReleaseAsset(response.json)
  const candidateUrls = [
    asset.url,
    ...(allowThirdPartyMirrors ? asset.mirrors : []),
  ].filter(Boolean)
  return {
    ...asset,
    candidateUrls,
    manifestUrl: response.finalUrl,
    rawManifest: response.json,
  }
}

export async function downloadMaaRelease({ destination, release, signal, maxBytes, onProgress }) {
  let lastError
  for (const url of release.candidateUrls) {
    try {
      const result = await downloadFile(url, destination, {
        signal,
        expectedSize: release.size,
        maxBytes,
        onProgress,
      })
      if (release.sha256 && result.sha256.toLowerCase() !== release.sha256) {
        await fs.rm(destination, { force: true })
        throw helperError('DOWNLOAD_CHECKSUM_MISMATCH', 'MAA 安装包 SHA-256 校验失败', {
          expected: release.sha256,
          actual: result.sha256,
        })
      }
      return { ...result, url }
    } catch (error) {
      lastError = error
      if (signal?.aborted) throw error
    }
  }
  throw lastError ?? helperError('DOWNLOAD_FAILED', 'MAA 安装包下载失败')
}

function safeZipEntryName(fileName) {
  if (typeof fileName !== 'string' || fileName.includes('\0')) return null
  const normalized = fileName.replaceAll('\\', '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null
  const parts = normalized.split('/')
  if (parts.some(part => part === '..')) return null
  return parts.filter(part => part !== '' && part !== '.').join('/')
}

function openZip(file) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (error, zip) => {
      if (error) reject(error)
      else resolve(zip)
    })
  })
}

function openEntryStream(zip, entry) {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error) reject(error)
      else resolve(stream)
    })
  })
}

async function extractZipSafeLegacy(zipPath, destination, {
  signal,
  maxEntries = 20_000,
  maxExtractedBytes = 16 * 1024 ** 3,
} = {}) {
  await ensureDir(destination)
  const root = path.resolve(destination)
  const zip = await openZip(zipPath)
  let count = 0
  let total = 0

  return new Promise((resolve, reject) => {
    // yauzl can sit between fs reads with no libuv handle keeping the event
    // loop alive. A large extraction would then exit with an unsettled
    // top-level await. Keep one explicit timer alive until end/fail.
    const keepAlive = setInterval(() => {}, 1000)
    const finish = value => {
      clearInterval(keepAlive)
      resolve(value)
    }
    const fail = async error => {
      clearInterval(keepAlive)
      try { zip.close() } catch {}
      reject(error)
    }
    zip.on('error', fail)
    zip.on('entry', entry => {
      void (async () => {
        try {
          if (signal?.aborted) throw signal.reason ?? new Error('aborted')
          count += 1
          if (count > maxEntries) throw helperError('ZIP_TOO_MANY_ENTRIES', '压缩包文件数量过多')
          const relative = safeZipEntryName(entry.fileName)
          if (relative === null) throw helperError('ZIP_UNSAFE_PATH', '压缩包包含不安全路径', { entry: entry.fileName })
          const mode = (entry.externalFileAttributes >>> 16) & 0o170000
          if (mode === 0o120000) throw helperError('ZIP_SYMLINK', '压缩包包含符号链接，已拒绝', { entry: entry.fileName })
          const target = path.resolve(root, relative)
          if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
            throw helperError('ZIP_PATH_ESCAPE', '压缩包路径越界', { entry: entry.fileName })
          }
          if (/\/$/.test(entry.fileName) || mode === 0o040000) {
            await fs.mkdir(target, { recursive: true })
            zip.readEntry()
            return
          }
          total += entry.uncompressedSize
          if (total > maxExtractedBytes) throw helperError('ZIP_TOO_LARGE', '压缩包解压后超过大小上限')
          await fs.mkdir(path.dirname(target), { recursive: true })
          const stream = await openEntryStream(zip, entry)
          await pipeline(stream, createWriteStream(target))
          zip.readEntry()
        } catch (error) {
          await fail(error)
        }
      })()
    })
    zip.on('end', finish)
    zip.readEntry()
  })
}

export async function probeMuMuInstaller({ signal } = {}) {
  return probeDownload(MUMU_DOWNLOAD_URL, { signal })
}

export async function downloadMuMuInstaller({ destination, signal, maxBytes = 512 * 1024 ** 2, onProgress } = {}) {
  const probe = await probeMuMuInstaller({ signal })
  return {
    probe,
    file: await downloadFile(MUMU_DOWNLOAD_URL, destination, {
      signal,
      expectedSize: probe.size,
      maxBytes,
      onProgress,
    }),
  }
}

export async function probeGameApk(client, { signal } = {}) {
  if (client !== 'official-cn') {
    throw helperError('GAME_SOURCE_UNSUPPORTED', '当前仅支持官服自动下载；其它客户端请提供本地 APK', { client })
  }
  return probeDownload(GAME_OFFICIAL_CN_DOWNLOAD_URL, {
    signal,
    headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 12)' },
  })
}

export async function downloadGameApk({ client, destination, signal, maxBytes, onProgress } = {}) {
  if (client !== 'official-cn') {
    throw helperError('GAME_SOURCE_UNSUPPORTED', '当前仅支持官服自动下载；其它客户端请提供本地 APK', { client })
  }
  const probe = await probeGameApk(client, { signal })
  if (!probe.contentType || !/android|package|octet-stream/i.test(probe.contentType)) {
    throw helperError('GAME_CONTENT_TYPE_INVALID', '游戏下载返回了非 APK 内容', {
      contentType: probe.contentType,
      url: probe.finalUrl,
    })
  }
  return {
    probe,
    file: await downloadFile(GAME_OFFICIAL_CN_DOWNLOAD_URL, destination, {
      signal,
      expectedSize: probe.size,
      maxBytes,
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 12)' },
      onProgress,
    }),
  }
}
