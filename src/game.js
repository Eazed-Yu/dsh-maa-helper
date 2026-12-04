// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { GAME_CLIENTS } from './constants.js'
import { helperError } from './errors.js'
import { formatBytes, pathExists } from './util.js'
import { downloadGameApk, probeGameApk } from './download.js'
import { getFreeDiskBytes } from './detect.js'
import { isPackageInstalled, launchPackage, waitForAdbDevice } from './adb.js'
import { getInstalledAppsWithMuMu, installApkWithMuMu } from './mumu.js'

export function gameClientInfo(client) {
  const info = GAME_CLIENTS[client]
  if (!info) throw helperError('GAME_CLIENT_UNSUPPORTED', `不支持的客户端：${client}`)
  return { client, ...info }
}

export async function detectInstalledGame({
  runner,
  adbPath,
  address,
  mumuManagerPath,
  instanceIndex,
  client,
  signal,
}) {
  const info = gameClientInfo(client)
  let installed = false
  if (adbPath && address) {
    installed = await isPackageInstalled(runner, adbPath, address, info.packageName, { signal }).catch(() => false)
  }
  if (!installed && mumuManagerPath) {
    const apps = await getInstalledAppsWithMuMu({ runner, managerPath: mumuManagerPath, instanceIndex, signal })
    installed = Boolean(apps && typeof apps === 'object' && apps[info.packageName])
  }
  return { installed, ...info }
}

async function validateApkFile(file, maxBytes) {
  const resolved = path.resolve(file)
  if (!(await pathExists(resolved))) throw helperError('GAME_APK_MISSING', 'APK 文件不存在', { file: resolved })
  if (path.extname(resolved).toLowerCase() !== '.apk') {
    throw helperError('GAME_APK_TYPE', '游戏安装文件不是 .apk', { file: resolved })
  }
  const stat = await fs.stat(resolved)
  if (stat.size < 1024 * 1024) throw helperError('GAME_APK_TOO_SMALL', 'APK 文件大小异常', { bytes: stat.size })
  if (stat.size > maxBytes) {
    throw helperError('GAME_APK_TOO_LARGE', 'APK 超过允许的大小', {
      bytes: stat.size,
      maxBytes,
      humanBytes: formatBytes(stat.size),
    })
  }
  const handle = await fs.open(resolved, 'r')
  try {
    const header = Buffer.alloc(4)
    await handle.read(header, 0, 4, 0)
    if (header.toString('hex') !== '504b0304') {
      throw helperError('GAME_APK_INVALID', '文件不是有效的 APK/ZIP', { file: resolved })
    }
  } finally {
    await handle.close()
  }
  return { path: resolved, bytes: stat.size }
}

export async function ensureGameInstalled({
  runner,
  consent,
  stateStore,
  adbPath,
  address,
  mumuManagerPath,
  instanceIndex,
  client,
  signal,
  onProgress = () => {},
} = {}) {
  const game = gameClientInfo(client)
  const detected = await detectInstalledGame({
    runner,
    adbPath,
    address,
    mumuManagerPath,
    instanceIndex,
    client,
    signal,
  })
  if (detected.installed) return { status: 'reused', ...detected }

  if (!consent.game.installIfMissing) {
    return { status: 'needs_user_action', reason: 'game-missing', ...detected }
  }
  if (!consent.network.allowDownloads && consent.game.source !== 'local-apk') {
    throw helperError('GAME_DOWNLOAD_DISABLED', '清单未允许下载游戏')
  }

  let apkPath
  let source = consent.game.source
  if (source === 'official') {
    if (client !== 'official-cn') {
      throw helperError('GAME_SOURCE_UNSUPPORTED', '当前仅支持官服自动下载；请提供本地 APK', { client })
    }
    onProgress('检查明日方舟官方安装包')
    const probe = await probeGameApk(client, { signal })
    if (probe.size && probe.size > consent.network.maxSingleDownloadBytes) {
      throw helperError('GAME_APK_TOO_LARGE', '游戏安装包超过清单允许的大小', {
        bytes: probe.size,
        maxBytes: consent.network.maxSingleDownloadBytes,
        humanBytes: formatBytes(probe.size),
      })
    }
    const diskTarget = stateStore.downloadsDir
    const free = await getFreeDiskBytes(diskTarget)
    if (free !== null && free < consent.network.minFreeDiskBytes + (probe.size ?? 0)) {
      throw helperError('DISK_SPACE_LOW', '磁盘剩余空间不足以下载并安装游戏', {
        free: formatBytes(free),
        required: formatBytes(consent.network.minFreeDiskBytes + (probe.size ?? 0)),
        path: diskTarget,
      })
    }
    const destination = path.join(stateStore.downloadsDir, `arknights-${client}.apk`)
    onProgress(`下载游戏安装包${probe.size ? `（${formatBytes(probe.size)}）` : ''}`)
    const download = await downloadGameApk({
      client,
      destination,
      signal,
      maxBytes: consent.network.maxSingleDownloadBytes,
      onProgress: progress => {
        if (progress.phase === 'download') {
          const percent = progress.total ? ` ${Math.floor((progress.downloaded / progress.total) * 100)}%` : ''
          onProgress(`下载游戏${percent} ${formatBytes(progress.downloaded)}${progress.total ? ` / ${formatBytes(progress.total)}` : ''}`)
        }
      },
    })
    apkPath = download.file.path
  } else if (source === 'local-apk') {
    if (!consent.game.apkPath) throw helperError('GAME_APK_MISSING', '清单设置为本地 APK，但未提供路径')
    apkPath = consent.game.apkPath
  } else if (source === 'none') {
    return { status: 'needs_user_action', reason: 'game-missing', ...detected }
  } else {
    return { status: 'needs_user_action', reason: 'store-assisted-install', ...detected }
  }

  const apk = await validateApkFile(apkPath, consent.network.maxSingleDownloadBytes)
  onProgress(`安装 ${game.label}（${formatBytes(apk.bytes)}）`)
  let installResult
  try {
    if (mumuManagerPath) {
      installResult = await installApkWithMuMu({
        runner,
        managerPath: mumuManagerPath,
        instanceIndex,
        apkPath: apk.path,
        signal,
      })
    } else {
      const { installApkWithAdb } = await import('./adb.js')
      installResult = await installApkWithAdb(runner, adbPath, address, apk.path, { signal })
    }
  } catch (error) {
    throw helperError('GAME_INSTALL_FAILED', '游戏 APK 安装失败', {
      apk: apk.path,
      bytes: apk.bytes,
      cause: error?.message,
    }, { cause: error })
  }

  await waitForAdbDevice(runner, adbPath, address, { signal, timeoutMs: 30_000 })
  const installed = await isPackageInstalled(runner, adbPath, address, game.packageName, { signal })
  if (!installed) {
    throw helperError('GAME_INSTALL_VERIFY_FAILED', 'APK 安装后未检测到游戏包', {
      packageName: game.packageName,
      installResult,
    })
  }

  let launched = false
  if (consent.game.launchAfterInstall) {
    onProgress('启动游戏')
    await launchPackage(runner, adbPath, address, game.packageName, game.startActivity, { signal })
    launched = true
  }
  return {
    status: 'installed',
    installed: true,
    packageName: game.packageName,
    label: game.label,
    apkPath: apk.path,
    apkBytes: apk.bytes,
    launched,
    stopAtLogin: consent.game.stopAtLogin,
  }
}
