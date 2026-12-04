// SPDX-License-Identifier: AGPL-3.0-only
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import yauzl from 'yauzl'
import { ensureDir } from './util.js'
import { helperError } from './errors.js'

function openZip(file) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (error, zip) => error ? reject(error) : resolve(zip))
  })
}

function safeEntryName(fileName) {
  if (typeof fileName !== 'string' || fileName.includes('\0')) return null
  const normalized = fileName.replaceAll('\\', '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null
  const parts = normalized.split('/')
  if (parts.some(part => part === '..')) return null
  return parts.filter(part => part !== '' && part !== '.').join('/')
}

async function validateEntries(zipPath, { signal, maxEntries, maxExtractedBytes }) {
  const zip = await openZip(zipPath)
  let count = 0
  let total = 0
  return new Promise((resolve, reject) => {
    const keepAlive = setInterval(() => {}, 1000)
    const finish = value => { clearInterval(keepAlive); resolve(value) }
    const fail = error => { clearInterval(keepAlive); try { zip.close() } catch {}; reject(error) }
    zip.on('error', fail)
    zip.on('entry', entry => {
      try {
        if (signal?.aborted) throw signal.reason ?? new Error('aborted')
        count += 1
        if (count > maxEntries) throw helperError('ZIP_TOO_MANY_ENTRIES', '压缩包文件数量过多')
        if (safeEntryName(entry.fileName) === null) throw helperError('ZIP_UNSAFE_PATH', '压缩包包含不安全路径', { entry: entry.fileName })
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000
        if (mode === 0o120000) throw helperError('ZIP_SYMLINK', '压缩包包含符号链接，已拒绝', { entry: entry.fileName })
        total += Number(entry.uncompressedSize) || 0
        if (total > maxExtractedBytes) throw helperError('ZIP_TOO_LARGE', '压缩包解压后超过大小上限')
        zip.readEntry()
      } catch (error) { fail(error) }
    })
    zip.on('end', () => finish({ count, total }))
    zip.readEntry()
  })
}
function psQuote(value) {
  return String(value).replaceAll("'", "''")
}

function runDotNetZip(zipPath, destination, { signal } = {}) {
  const script = "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('" + psQuote(zipPath) + "', '" + psQuote(destination) + "')"
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stdout.on('data', () => {})
    child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-8192) })
    child.once('error', reject)
    child.once('close', code => code === 0 ? resolve() : reject(helperError('ZIP_EXTRACT_FAILED', '.NET ZipFile 解压失败', { code, stderr })))
    signal?.addEventListener('abort', () => child.kill('SIGTERM'), { once: true })
  })
}
export async function extractZipSafe(zipPath, destination, {
  signal,
  maxEntries = 20_000,
  maxExtractedBytes = 16 * 1024 ** 3,
} = {}) {
  if (process.platform !== 'win32') throw helperError('ZIP_PLATFORM_UNSUPPORTED', 'MAA Helper v1 仅支持 Windows 解压')
  await validateEntries(zipPath, { signal, maxEntries, maxExtractedBytes })
  try {
    const existing = await fs.readdir(destination)
    if (existing.length > 0) throw helperError('ZIP_DESTINATION_NOT_EMPTY', '解压目标目录必须为空', { destination })
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  await runDotNetZip(zipPath, destination, { signal })
  await ensureDir(destination)
  return { destination: path.resolve(destination) }
}
