// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { defaultInstallRoot } from './constants.js'
import { helperError } from './errors.js'
import {
  detectMaa,
  getFreeDiskBytes,
  queryProcesses,
  normalizeMaaRoot,
} from './detect.js'
import {
  downloadMaaRelease,
  extractZipSafe,
  getMaaReleaseInfo,
} from './download.js'
import { ensureDir, formatBytes, pathExists, poll, sleep } from './util.js'
import { launchDetached } from './runner.js'
import { maaConfigPath } from './maa-config.js'

function timestampSuffix() {
  const now = new Date()
  const pad = value => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

async function findMaaExe(root, maxDepth = 3) {
  const queue = [{ dir: root, depth: 0 }]
  while (queue.length) {
    const { dir, depth } = queue.shift()
    const direct = path.join(dir, 'MAA.exe')
    if (await pathExists(direct)) return direct
    if (depth >= maxDepth) continue
    let entries
    try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (entry.isDirectory()) queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 })
    }
  }
  return null
}

async function flattenSingleWrapper(staging) {
  if (await pathExists(path.join(staging, 'MAA.exe'))) return staging
  const exe = await findMaaExe(staging)
  if (!exe) throw helperError('MAA_EXE_MISSING', 'MAA 安装包中未找到 MAA.exe')
  const nestedRoot = path.dirname(exe)
  if (path.resolve(nestedRoot) === path.resolve(staging)) return staging
  for (const entry of await fs.readdir(nestedRoot, { withFileTypes: true })) {
    const from = path.join(nestedRoot, entry.name)
    const to = path.join(staging, entry.name)
    if (await pathExists(to)) throw helperError('MAA_ARCHIVE_LAYOUT_UNSUPPORTED', 'MAA 安装包目录结构不符合预期')
    await fs.rename(from, to)
  }
  return staging
}

export async function installMaa({
  config = {},
  stateStore,
  runner,
  consent,
  signal,
  onProgress = () => {},
  force = false,
} = {}) {
  const state = await stateStore.readState()
  const detected = await detectMaa({ config, state, runner, signal })
  if (detected.found && !force) {
    return { status: 'reused', root: detected.root, detected }
  }
  if (consent.maa.mode === 'reuse-only') {
    throw helperError('MAA_NOT_FOUND', '未找到可复用的 MAA，但清单设置为不安装')
  }
  if (!consent.network.allowDownloads) {
    throw helperError('MAA_DOWNLOAD_DISABLED', '清单未允许下载 MAA')
  }

  const targetRoot = normalizeMaaRoot(config.maa?.installRoot || config.maa?.path || defaultInstallRoot())
  if (!targetRoot) throw helperError('MAA_INSTALL_PATH_INVALID', 'MAA 安装目录无效')
  const parent = path.dirname(targetRoot)
  await ensureDir(parent)
  const free = await getFreeDiskBytes(parent)
  if (free !== null && free < consent.network.minFreeDiskBytes) {
    throw helperError('DISK_SPACE_LOW', '磁盘剩余空间不足', {
      free: formatBytes(free),
      required: formatBytes(consent.network.minFreeDiskBytes),
      path: parent,
    })
  }

  if (await pathExists(targetRoot)) {
    if (!force) {
      throw helperError('MAA_INSTALL_TARGET_EXISTS', 'MAA 安装目录已存在且不是有效安装，请检查或使用 force', {
        targetRoot,
      })
    }
    const backup = `${targetRoot}.old-${timestampSuffix()}`
    await fs.rename(targetRoot, backup)
    onProgress(`已备份旧目录到 ${backup}`)
  }

  onProgress('获取 MAA 官方版本信息')
  const release = await getMaaReleaseInfo({ signal, allowThirdPartyMirrors: consent.network.allowThirdPartyMirrors })
  onProgress(`准备下载 MAA ${release.version}`)
  const downloadPath = path.join(stateStore.downloadsDir, release.name)
  const download = await downloadMaaRelease({
    destination: downloadPath,
    release,
    signal,
    maxBytes: consent.network.maxSingleDownloadBytes,
    onProgress: progress => {
      if (progress.phase === 'download') {
        const percent = progress.total ? ` ${Math.floor((progress.downloaded / progress.total) * 100)}%` : ''
        onProgress(`下载 MAA${percent} ${formatBytes(progress.downloaded)}${progress.total ? ` / ${formatBytes(progress.total)}` : ''}`)
      }
    },
  })

  const staging = path.join(parent, `.MaaAssistantArknights.staging-${process.pid}-${Date.now()}`)
  await fs.rm(staging, { recursive: true, force: true })
  await ensureDir(staging)
  try {
    onProgress('解压 MAA')
    await extractZipSafe(downloadPath, staging, {
      signal,
      maxExtractedBytes: consent.network.maxSingleDownloadBytes,
    })
    await flattenSingleWrapper(staging)
    if (!(await pathExists(path.join(staging, 'MAA.exe')))) {
      throw helperError('MAA_EXE_MISSING', '解压后未找到 MAA.exe')
    }
    if (!(await pathExists(path.join(staging, 'MaaCore.dll')))) {
      throw helperError('MAA_CORE_MISSING', '解压后未找到 MaaCore.dll')
    }
    await fs.rename(staging, targetRoot)
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {})
    throw error
  }

  const newState = await stateStore.patchState({
    maaInstallRoot: targetRoot,
    maaVersion: release.version,
    maaAsset: release.name,
    maaDownloadSha256: download.sha256,
    maaInstalledAt: new Date().toISOString(),
  })
  onProgress('MAA 安装完成')
  return {
    status: force ? 'reinstalled' : 'installed',
    root: targetRoot,
    release: {
      version: release.version,
      asset: release.name,
      url: download.url,
      sha256: download.sha256,
    },
    state: newState,
  }
}

async function isPidRunning(runner, pid, signal) {
  const result = await runner.powershell(
    `$ErrorActionPreference='SilentlyContinue'; if (Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue) { 'running' } else { 'stopped' }`,
    { signal, timeoutMs: 10_000 },
  )
  return result.stdout.trim() === 'running'
}

export async function closeProcessGracefully(runner, pid, { signal, timeoutMs = 10_000, forceAfterGrace = false } = {}) {
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue
if (-not $p) { exit 0 }
$null = $p.CloseMainWindow()
$exited = $p.WaitForExit(${Number(timeoutMs)})
if (-not $exited -and ${forceAfterGrace ? '$true' : '$false'}) {
  Stop-Process -Id ${Number(pid)} -Force
  Wait-Process -Id ${Number(pid)} -Timeout 10 -ErrorAction SilentlyContinue
  exit 0
}
if (-not $exited) { exit 3 }
exit 0
`.trim()
  const result = await runner.powershell(script, { signal, timeoutMs: timeoutMs + 12_000 })
  if (result.exitCode !== 0) {
    throw helperError('MAA_CLOSE_FAILED', '无法关闭 MAA，请手动关闭后重试', { pid, exitCode: result.exitCode })
  }
}

export async function ensureMaaGuiConfig({
  root,
  runner,
  signal,
  onProgress = () => {},
  timeoutMs = 60_000,
} = {}) {
  const configFile = maaConfigPath(root)
  if (await pathExists(configFile)) return { configFile, created: false }
  const processes = (await queryProcesses(runner, signal))
    .filter(processInfo => String(processInfo.name ?? '').replace(/\.exe$/i, '') === 'MAA')
  if (processes.length > 0) {
    throw helperError('MAA_MUST_BE_CLOSED', 'MAA 正在运行，必须关闭 MAA 后才能初始化配置', {
      processes,
    })
  }

  onProgress('首次启动 MAA 以生成配置')
  const exe = path.join(root, 'MAA.exe')
  if (!(await pathExists(exe))) throw helperError('MAA_EXE_MISSING', '未找到 MAA.exe', { root })
  const pid = launchDetached(exe, ['--skip-startup-auto-run'], { cwd: root })
  let configCreated = false
  try {
    await poll(async () => {
      if (await pathExists(configFile)) return true
      if (!(await isPidRunning(runner, pid, signal))) {
        throw helperError('MAA_CONFIG_INIT_FAILED', 'MAA 启动后退出，未能生成配置文件', {
          root,
          pid,
          hint: '请检查 Visual C++ 运行库是否已安装，并尝试手动启动 MAA 一次。',
        })
      }
      return undefined
    }, { timeoutMs, intervalMs: 1000, signal })
    configCreated = true
    await sleep(1200, signal)
  } finally {
    if (await isPidRunning(runner, pid, signal).catch(() => false)) {
      await closeProcessGracefully(runner, pid, { signal, forceAfterGrace: true }).catch(() => {})
    }
  }
  if (!configCreated || !(await pathExists(configFile))) {
    throw helperError('MAA_CONFIG_INIT_FAILED', 'MAA 配置文件生成失败', {
      configFile,
      hint: '请手动启动 MAA 一次，完成首次引导和依赖安装后重试。',
    })
  }
  return { configFile, created: true, pid }
}

export async function launchMaa(root, { skipStartupAutoRun = false } = {}) {
  const exe = path.join(root, 'MAA.exe')
  if (!(await pathExists(exe))) throw helperError('MAA_EXE_MISSING', '未找到 MAA.exe', { root })
  return launchDetached(exe, skipStartupAutoRun ? ['--skip-startup-auto-run'] : [], { cwd: root })
}
