// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path'
import { detectMuMu } from './detect.js'
import { downloadMuMuInstaller } from './download.js'
import { helperError } from './errors.js'
import { formatBytes, poll } from './util.js'
import {
  ensureMuMuInstance,
  getMuMuSettings,
  restartMuMuInstance,
  setMuMuResolution,
} from './mumu.js'
import { launchDetached } from './runner.js'

function readSetting(value, key) {
  if (!value || typeof value !== 'object') return undefined
  if (Object.prototype.hasOwnProperty.call(value, key)) return value[key]
  if (value.data && Object.prototype.hasOwnProperty.call(value.data, key)) return value.data[key]
  if (Array.isArray(value)) {
    const found = value.find(item => item?.[key] !== undefined)
    return found?.[key]
  }
  return undefined
}

function parseResolution(value) {
  const match = String(value ?? '').match(/(\d+)\s*[xX×]\s*(\d+)/)
  if (!match) return null
  return { width: Number(match[1]), height: Number(match[2]) }
}

export async function ensureMuMuResolution({
  runner,
  managerPath,
  instanceIndex,
  consent,
  signal,
  onProgress = () => {},
}) {
  const resolution = consent.emulator.resolution
  if (resolution === 'keep-current') return { status: 'kept' }
  if (!consent.emulator.modifyEmulatorSettings) return { status: 'kept', reason: 'not-authorized-to-modify' }
  const requested = parseResolution(resolution)
  if (!requested) throw helperError('EMULATOR_RESOLUTION_INVALID', `无法解析分辨率 ${resolution}`)
  let current
  try {
    current = await getMuMuSettings({
      runner,
      managerPath,
      instanceIndex,
      keys: ['resolution_width.custom', 'resolution_height.custom', 'resolution_mode'],
      signal,
    })
  } catch {
    current = null
  }
  const currentWidth = Number(readSetting(current, 'resolution_width.custom') ?? readSetting(current, 'resolution_width'))
  const currentHeight = Number(readSetting(current, 'resolution_height.custom') ?? readSetting(current, 'resolution_height'))
  if (currentWidth === requested.width && currentHeight === requested.height) {
    return { status: 'already-configured', width: currentWidth, height: currentHeight }
  }
  onProgress(`设置模拟器分辨率为 ${requested.width}×${requested.height}`)
  await setMuMuResolution({
    runner,
    managerPath,
    instanceIndex,
    width: requested.width,
    height: requested.height,
    signal,
  })
  onProgress('重启模拟器以应用分辨率')
  await restartMuMuInstance({ runner, managerPath, instanceIndex, signal })
  const applied = await poll(async () => {
    const next = await getMuMuSettings({
      runner,
      managerPath,
      instanceIndex,
      keys: ['resolution_width.custom', 'resolution_height.custom', 'resolution_mode'],
      signal,
    })
    return Number(readSetting(next, 'resolution_width.custom') ?? readSetting(next, 'resolution_width')) === requested.width
      && Number(readSetting(next, 'resolution_height.custom') ?? readSetting(next, 'resolution_height')) === requested.height
      ? next
      : undefined
  }, { timeoutMs: 60_000, intervalMs: 1500, signal })
  if (!applied) {
    throw helperError('EMULATOR_RESOLUTION_FAILED', '模拟器分辨率设置后未生效', {
      requested,
    })
  }
  return {
    status: 'changed',
    width: requested.width,
    height: requested.height,
    previousWidth: Number.isFinite(currentWidth) ? currentWidth : null,
    previousHeight: Number.isFinite(currentHeight) ? currentHeight : null,
  }
}

export async function ensureMuMuReady({
  config = {},
  stateStore,
  runner,
  consent,
  signal,
  onProgress = () => {},
} = {}) {
  const state = await stateStore.readState()
  let detected = await detectMuMu({ config, state, runner, signal })
  if (!detected.found) {
    if (!consent.emulator.installIfMissing) {
      return { status: 'needs_user_action', reason: 'emulator-missing', detected }
    }
    if (!consent.network.allowDownloads) {
      throw helperError('EMULATOR_DOWNLOAD_DISABLED', '清单未允许下载模拟器')
    }
    if (!consent.emulator.allowUac) {
      throw helperError('EMULATOR_UAC_DISABLED', '清单未允许运行需要 UAC 的模拟器安装器')
    }
    if (!consent.emulator.acceptVendorEula) {
      throw helperError('EMULATOR_EULA_NOT_ACCEPTED', '清单未确认模拟器厂商协议')
    }
    onProgress('获取 MuMu 官方安装器')
    const installerPath = path.join(stateStore.downloadsDir, 'MuMu-installer.exe')
    const download = await downloadMuMuInstaller({
      destination: installerPath,
      signal,
      onProgress: progress => {
        if (progress.phase === 'download') {
          const percent = progress.total ? ` ${Math.floor((progress.downloaded / progress.total) * 100)}%` : ''
          onProgress(`下载 MuMu 安装器${percent} ${formatBytes(progress.downloaded)}`)
        }
      },
    })
    onProgress('启动 MuMu 官方安装器；请在安装器中完成 UAC、协议和安装路径确认')
    const pid = launchDetached(download.file.path, [], { cwd: path.dirname(download.file.path) })
    return {
      status: 'needs_user_action',
      reason: 'complete-emulator-installation',
      installerPath: download.file.path,
      installerSha256: download.file.sha256,
      installerPid: pid,
      next: '完成 MuMu 安装后重新运行 maa_setup。',
    }
  }

  if (!detected.managerPath) {
    throw helperError('MUMU_MANAGER_MISSING', '检测到 MuMu，但未找到 MuMuManager.exe', { root: detected.root })
  }
  await stateStore.patchState({
    mumuRoot: detected.root,
    mumuManagerPath: detected.managerPath,
    mumuAdbPath: detected.adbPath,
  })
  onProgress('启动或复用 MuMu 实例')
  const info = await ensureMuMuInstance({
    runner,
    managerPath: detected.managerPath,
    instanceIndex: consent.emulator.instanceIndex,
    androidVersion: consent.emulator.androidVersion,
    createIfMissing: consent.emulator.createInstanceIfMissing,
    launchIfStopped: true,
    signal,
    onProgress,
  })
  const resolution = await ensureMuMuResolution({
    runner,
    managerPath: detected.managerPath,
    instanceIndex: consent.emulator.instanceIndex,
    consent,
    signal,
    onProgress,
  }).catch(error => ({ status: 'failed', reason: error?.message ?? String(error) }))
  const refreshed = await detectMuMu({ config, state: await stateStore.readState(), runner, signal })
  let finalInfo = info
  if (resolution.status === 'changed') {
    finalInfo = await ensureMuMuInstance({
      runner,
      managerPath: refreshed.managerPath ?? detected.managerPath,
      instanceIndex: consent.emulator.instanceIndex,
      androidVersion: consent.emulator.androidVersion,
      createIfMissing: false,
      launchIfStopped: true,
      signal,
      onProgress,
    })
  }
  return {
    status: 'ready',
    detected: refreshed.found ? refreshed : detected,
    info: finalInfo,
    resolution,
  }
}
