// SPDX-License-Identifier: AGPL-3.0-only
import os from 'node:os'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import {
  MAA_PROCESS_NAMES,
  MAA_REGISTRY_SCRIPT,
  MAA_SHORTCUT_SCRIPT,
  MUMU_PROCESS_NAMES,
  MUMU_REGISTRY_SCRIPT,
  PROCESS_QUERY_SCRIPT,
  defaultInstallRoot,
} from './constants.js'
import { normalizedArray, pathExists, readJson, expandHomePath, escapePowerShellSingleQuoted } from './util.js'

export function getOsInfo() {
  return {
    platform: process.platform,
    arch: process.arch,
    label: `${os.type()} ${os.release()} ${process.arch}`,
    hostname: os.hostname(),
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
  }
}

export async function getFreeDiskBytes(target) {
  try {
    const stats = await fs.statfs(target)
    return Number(stats.bavail) * Number(stats.bsize)
  } catch {
    return null
  }
}

export async function queryProcesses(runner, signal) {
  try {
    const parsed = await runner.powershellJson(PROCESS_QUERY_SCRIPT, { signal })
    return normalizedArray(parsed).filter(item => item && typeof item === 'object')
  } catch {
    return []
  }
}

export function normalizeMaaRoot(candidate) {
  if (!candidate || typeof candidate !== 'string') return null
  const expanded = path.resolve(expandHomePath(candidate.trim()))
  return path.extname(expanded).toLowerCase() === '.exe' ? path.dirname(expanded) : expanded
}

export async function isMaaRoot(root) {
  if (!root) return false
  return (await pathExists(path.join(root, 'MAA.exe'))) && (await pathExists(path.join(root, 'MaaCore.dll')))
}

export function normalizeMuMuRootFromProcess(processInfo) {
  const exe = processInfo?.path
  if (!exe) return null
  const lower = exe.toLowerCase()
  const marker = `${path.sep}nx_device${path.sep}`.toLowerCase()
  if (lower.includes(marker)) {
    const index = lower.indexOf(marker)
    return exe.slice(0, index)
  }
  const dir = path.dirname(exe)
  if (path.basename(dir).toLowerCase() === 'nx_main') return path.dirname(dir)
  if (processInfo.name?.toLowerCase().startsWith('mumu')) return path.dirname(dir)
  return null
}

export async function isMuMuRoot(root) {
  if (!root) return false
  return pathExists(path.join(root, 'nx_main', 'MuMuManager.exe'))
}

export function findMuMuAdb(root) {
  if (!root) return null
  const candidates = [
    path.join(root, 'nx_main', 'adb.exe'),
    path.join(root, 'nx_device', '15.0', 'shell', 'adb.exe'),
    path.join(root, 'nx_device', '12.0', 'shell', 'adb.exe'),
    path.join(root, 'shell', 'adb.exe'),
  ]
  return candidates.find(candidate => {
    try {
      return requireExistsSync(candidate)
    } catch {
      return false
    }
  }) ?? null
}

function requireExistsSync(file) {
  return fsSyncExists(file)
}

// Kept separate so tests can replace filesystem-backed detection.
import { existsSync as fsSyncExists } from 'node:fs'

export async function listRegistryApps(runner, kind, signal) {
  const script = kind === 'mumu' ? MUMU_REGISTRY_SCRIPT : MAA_REGISTRY_SCRIPT
  try {
    const parsed = await runner.powershellJson(script, { signal })
    return normalizedArray(parsed).filter(item => item && typeof item === 'object')
  } catch {
    return []
  }
}

function rootsFromRegistry(app) {
  const roots = []
  if (app.installLocation) roots.push(app.installLocation)
  const uninstall = app.uninstallString
  if (typeof uninstall === 'string') {
    const match = uninstall.match(/^"?(.*?)(?:uninstall\.exe)"?/i)
    if (match?.[1]) roots.push(match[1])
  }
  return roots
}

export async function listMaaShortcuts(runner, signal) {
  try {
    const parsed = await runner.powershellJson(MAA_SHORTCUT_SCRIPT, { signal, timeoutMs: 20_000 })
    return normalizedArray(parsed).filter(item => item && typeof item.targetPath === 'string')
  } catch {
    return []
  }
}

export function parseMaaVersion(value) {
  const match = String(value ?? '').match(/(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?/)
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null
}

export function isSupportedMaaVersion(version) {
  const parsed = parseMaaVersion(version)
  if (!parsed) return false
  const [major, minor] = parsed.split('.').map(Number)
  return major === 6 && minor >= 20
}
export async function detectMaa({ config = {}, state = {}, runner, signal } = {}) {
  const processes = await queryProcesses(runner, signal)
  const runningProcesses = processes.filter(processInfo =>
    MAA_PROCESS_NAMES.includes(String(processInfo.name ?? '').replace(/\.exe$/i, '')),
  )

  const candidates = [
    config.maa?.path,
    state.maaInstallRoot,
    defaultInstallRoot(),
    ...runningProcesses.map(processInfo => processInfo.path ? path.dirname(processInfo.path) : null),
    ...(await listRegistryApps(runner, 'maa', signal)).flatMap(rootsFromRegistry),
    ...(await listMaaShortcuts(runner, signal)).map(item => path.dirname(item.targetPath)),
    path.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'MaaAssistantArknights'),
    path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'MaaAssistantArknights'),
  ]
    .map(normalizeMaaRoot)
    .filter(Boolean)

  let root = null
  for (const candidate of [...new Set(candidates)]) {
    if (await isMaaRoot(candidate)) {
      root = candidate
      break
    }
  }

  if (!root) {
    return {
      found: false,
      root: null,
      running: runningProcesses.length > 0,
      processes: runningProcesses,
      config: null,
    }
  }

  const versionInfo = await getFileVersion(runner, path.join(root, 'MAA.exe'), signal)
  const version = parseMaaVersion(versionInfo?.productVersion ?? versionInfo?.fileVersion)
  const configFile = path.join(root, 'config', 'gui.new.json')
  let configSummary = null
  try {
    const parsed = await readJson(configFile, null)
    if (parsed) configSummary = summarizeMaaConfig(parsed)
  } catch {}

  return {
    found: true,
    root,
    version,
    supportedVersion: isSupportedMaaVersion(version),
    running: runningProcesses.some(processInfo => processInfo.path && path.dirname(processInfo.path) === root)
      || runningProcesses.length > 0,
    processes: runningProcesses,
    configFile,
    configExists: await pathExists(configFile),
    config: configSummary,
  }
}

export function summarizeMaaConfig(rootConfig) {
  if (!rootConfig || typeof rootConfig !== 'object') return null
  const current = typeof rootConfig.Current === 'string' ? rootConfig.Current : null
  const profile = current && rootConfig.Configurations?.[current]
  const connect = profile?.Gui?.ConnectSettings
  const runtime = profile?.Gui?.RuntimeSettings
  return {
    configVersion: rootConfig.ConfigVersion ?? null,
    current,
    adbPath: connect?.AdbPath ?? null,
    address: connect?.Address ?? null,
    connectionConfig: connect?.Config ?? null,
    touchMode: connect?.TouchMode ?? null,
    clientType: runtime?.ClientType ?? null,
    muMuExtrasEnabled: connect?.Extras?.MuMuEmulator12?.IsEnabled ?? false,
  }
}

export async function detectMuMu({ config = {}, state = {}, runner, signal } = {}) {
  const processes = await queryProcesses(runner, signal)
  const runningProcesses = processes.filter(processInfo =>
    MUMU_PROCESS_NAMES.includes(String(processInfo.name ?? '').replace(/\.exe$/i, '')),
  )

  const candidates = [
    config.emulator?.path,
    state.mumuRoot,
    ...runningProcesses.map(normalizeMuMuRootFromProcess),
    ...(await listRegistryApps(runner, 'mumu', signal)).flatMap(rootsFromRegistry),
    path.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Netease', 'MuMu'),
    path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Netease', 'MuMu'),
    'D:\\Program Files\\Netease\\MuMu',
    path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'Programs', 'MuMu'),
  ]
    .filter(Boolean)
    .map(root => path.resolve(expandHomePath(root)))

  let root = null
  for (const candidate of [...new Set(candidates.map(item => item.toLowerCase()))]) {
    const original = candidates.find(item => item.toLowerCase() === candidate)
    if (await isMuMuRoot(original)) {
      root = original
      break
    }
  }

  return {
    found: Boolean(root),
    label: 'MuMu 模拟器',
    root,
    managerPath: root ? path.join(root, 'nx_main', 'MuMuManager.exe') : null,
    adbPath: root ? findMuMuAdb(root) : null,
    running: runningProcesses.length > 0,
    processes: runningProcesses,
  }
}

export async function detectGameByAdb({ adb, address, packages }) {
  if (!adb || !address || !packages) return { installed: false, packageName: null }
  return { installed: false, packageName: packages }
}

export function platformSupported() {
  return process.platform === 'win32' && process.arch === 'x64'
}

export async function getFileVersion(runner, file, signal) {
  const script = `$ErrorActionPreference='SilentlyContinue'; $v=(Get-Item -LiteralPath '${escapePowerShellSingleQuoted(file)}').VersionInfo; [pscustomobject]@{fileVersion=$v.FileVersion;productVersion=$v.ProductVersion} | ConvertTo-Json -Compress`
  try {
    return await runner.powershellJson(script, { signal, timeoutMs: 10_000 })
  } catch {
    return null
  }
}
