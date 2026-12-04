// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path'
import { parseJsonLoose, poll } from './util.js'
import { helperError } from './errors.js'

export async function runMuMuManager(runner, managerPath, args, options = {}) {
  if (!managerPath) throw helperError('MUMU_MANAGER_MISSING', '未找到 MuMuManager.exe')
  return runner.run([managerPath, ...args], {
    cwd: path.dirname(managerPath),
    timeoutMs: options.timeoutMs ?? 30_000,
    signal: options.signal,
    maxBytes: options.maxBytes ?? 2 * 1024 * 1024,
    graceMs: options.graceMs ?? 5000,
  })
}

export async function runMuMuManagerJson(runner, managerPath, args, options = {}) {
  const result = await runMuMuManager(runner, managerPath, args, options)
  const parsed = parseJsonLoose(result.stdout)
  if (result.exitCode !== 0) {
    throw helperError('MUMU_MANAGER_FAILED', 'MuMuManager 执行失败', {
      args,
      exitCode: result.exitCode,
      stdout: result.stdout?.slice(-4000),
      stderr: result.stderr?.slice(-4000),
      parsed,
    })
  }
  if (parsed === undefined) {
    throw helperError('MUMU_MANAGER_BAD_JSON', 'MuMuManager 返回了无法解析的结果', {
      args,
      stdout: result.stdout?.slice(-4000),
      stderr: result.stderr?.slice(-4000),
    })
  }
  return parsed
}

export async function getMuMuVersion(runner, managerPath, options = {}) {
  return runMuMuManagerJson(runner, managerPath, ['version'], options)
}

export async function getMuMuInfo(runner, managerPath, instanceIndex, options = {}) {
  return runMuMuManagerJson(
    runner,
    managerPath,
    ['info', '-v', String(instanceIndex)],
    { ...options, timeoutMs: options.timeoutMs ?? 15_000 },
  )
}

export function normalizeMuMuInfo(info) {
  if (!info || typeof info !== 'object' || Array.isArray(info)) return null
  const port = Number(info.adb_port)
  return {
    raw: info,
    index: Number.isFinite(Number(info.index)) ? Number(info.index) : null,
    name: typeof info.name === 'string' ? info.name : null,
    androidVersion: typeof info.android_version === 'string' ? info.android_version : null,
    adbHost: typeof info.adb_host_ip === 'string' ? info.adb_host_ip : '127.0.0.1',
    adbPort: Number.isFinite(port) && port > 0 ? port : null,
    address: Number.isFinite(port) && port > 0 ? `127.0.0.1:${port}` : null,
    androidStarted: info.is_android_started === true,
    processStarted: info.is_process_started === true,
    playerState: typeof info.player_state === 'string' ? info.player_state : null,
    hypervEnabled: info.hyperv_enabled === true,
    vtEnabled: info.vt_enabled === true,
    errorCode: Number(info.error_code ?? 0),
    errorMessage: typeof info.launch_err_msg === 'string' ? info.launch_err_msg : '',
  }
}

export async function ensureMuMuInstance({
  runner,
  managerPath,
  instanceIndex = 0,
  androidVersion = 12,
  createIfMissing = true,
  launchIfStopped = true,
  signal,
  timeoutMs = 150_000,
  onProgress = () => {},
}) {
  let info
  try {
    info = normalizeMuMuInfo(await getMuMuInfo(runner, managerPath, instanceIndex, { signal }))
  } catch (error) {
    if (!createIfMissing) throw error
    onProgress(`创建 MuMu 实例 ${instanceIndex}`)
    await runMuMuManagerJson(
      runner,
      managerPath,
      ['create', '--vmindex', String(instanceIndex), '--version', String(androidVersion)],
      { signal, timeoutMs: 180_000 },
    )
    info = normalizeMuMuInfo(await getMuMuInfo(runner, managerPath, instanceIndex, { signal }))
  }

  if (!info) throw helperError('MUMU_INFO_INVALID', '无法解析 MuMu 实例信息')

  if (launchIfStopped && (!info.androidStarted || info.playerState !== 'start_finished')) {
    onProgress(`启动 MuMu 实例 ${instanceIndex}`)
    await runMuMuManagerJson(
      runner,
      managerPath,
      ['control', '-v', String(instanceIndex), 'launch'],
      { signal, timeoutMs: 60_000 },
    )
    info = await poll(async () => {
      const next = normalizeMuMuInfo(await getMuMuInfo(runner, managerPath, instanceIndex, { signal }))
      return next?.androidStarted && next?.playerState === 'start_finished' ? next : undefined
    }, { timeoutMs, intervalMs: 1500, signal })
  }

  if (!info) throw helperError('MUMU_START_TIMEOUT', 'MuMu 实例启动超时')
  if (!info.address) {
    throw helperError('MUMU_ADB_PORT_MISSING', 'MuMu 实例没有可用的 ADB 端口', { info })
  }
  return info
}

export async function installApkWithMuMu({ runner, managerPath, instanceIndex, apkPath, signal, timeoutMs = 30 * 60_000 }) {
  return runMuMuManagerJson(
    runner,
    managerPath,
    ['control', '-v', String(instanceIndex), 'app', 'install', '--apk', apkPath],
    { signal, timeoutMs, graceMs: 10_000, maxBytes: 4 * 1024 * 1024 },
  )
}

export async function launchAppWithMuMu({ runner, managerPath, instanceIndex, packageName, signal }) {
  return runMuMuManagerJson(
    runner,
    managerPath,
    ['control', '-v', String(instanceIndex), 'app', 'launch', '--package', packageName],
    { signal, timeoutMs: 60_000 },
  )
}

export async function closeAppWithMuMu({ runner, managerPath, instanceIndex, packageName, signal }) {
  return runMuMuManagerJson(
    runner,
    managerPath,
    ['control', '-v', String(instanceIndex), 'app', 'close', '--package', packageName],
    { signal, timeoutMs: 60_000 },
  )
}

export async function getAppInfoWithMuMu({ runner, managerPath, instanceIndex, packageName, signal }) {
  try {
    return await runMuMuManagerJson(
      runner,
      managerPath,
      ['control', '-v', String(instanceIndex), 'app', 'info', '--package', packageName],
      { signal, timeoutMs: 30_000 },
    )
  } catch {
    return null
  }
}

export async function getInstalledAppsWithMuMu({ runner, managerPath, instanceIndex, signal }) {
  try {
    return await runMuMuManagerJson(
      runner,
      managerPath,
      ['control', '-v', String(instanceIndex), 'app', 'info', '--installed'],
      { signal, timeoutMs: 60_000, maxBytes: 8 * 1024 * 1024 },
    )
  } catch {
    return null
  }
}

export async function getMuMuSettings({ runner, managerPath, instanceIndex, keys, signal }) {
  const args = ['setting', '-v', String(instanceIndex)]
  for (const key of keys) args.push('-k', key)
  return runMuMuManagerJson(runner, managerPath, args, { signal, timeoutMs: 20_000 })
}

export async function setMuMuResolution({
  runner,
  managerPath,
  instanceIndex,
  width = 1920,
  height = 1080,
  dpi = 320,
  signal,
}) {
  const writes = [
    ['resolution_mode', 'custom'],
    ['resolution_width.custom', String(width)],
    ['resolution_height.custom', String(height)],
    ['resolution_dpi.custom', String(dpi)],
  ]
  const results = []
  for (const [key, value] of writes) {
    results.push(await runMuMuManagerJson(
      runner,
      managerPath,
      ['setting', '-v', String(instanceIndex), '-k', key, '-val', value],
      { signal, timeoutMs: 30_000 },
    ))
  }
  return results
}

export async function restartMuMuInstance({ runner, managerPath, instanceIndex, signal }) {
  return runMuMuManagerJson(
    runner,
    managerPath,
    ['control', '-v', String(instanceIndex), 'restart'],
    { signal, timeoutMs: 120_000, graceMs: 10_000 },
  )
}
