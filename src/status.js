// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path'
import { detectMaa, detectMuMu, getFreeDiskBytes, getOsInfo, platformSupported } from './detect.js'
import { getMuMuInfo, normalizeMuMuInfo, ensureMuMuInstance } from './mumu.js'
import {
  adbConnect,
  adbDevices,
  getDeviceInfo,
  isPackageInstalled,
  selectAdbDevice,
} from './adb.js'
import { GAME_CLIENTS } from './constants.js'
import { defaultConsent } from './checklist.js'
import { helperError } from './errors.js'
import { formatBytes } from './util.js'

export function redactLogText(text) {
  if (typeof text !== 'string') return text
  return text
    .replace(/((?:password|passwd|token|secret|authorization|cookie)\s*[=:]\s*)\S+/gi, '$1[redacted]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]')
    .replace(/([A-Za-z]:\\Users\\)[^\\\s]+/gi, '$1[user]')
}

export async function resolveRunningDevice({
  config,
  stateStore,
  runner,
  consent,
  signal,
  startIfNeeded = false,
} = {}) {
  const state = await stateStore.readState()
  const mumu = await detectMuMu({ config, state, runner, signal })
  if (!mumu.found) throw helperError('EMULATOR_NOT_FOUND', '未找到 MuMu 模拟器')
  if (!mumu.managerPath) throw helperError('MUMU_MANAGER_MISSING', '未找到 MuMuManager.exe')
  const instanceIndex = consent?.emulator?.instanceIndex ?? 0
  let info
  if (startIfNeeded) {
    info = await ensureMuMuInstance({
      runner,
      managerPath: mumu.managerPath,
      instanceIndex,
      androidVersion: consent?.emulator?.androidVersion ?? 12,
      createIfMissing: consent?.emulator?.createInstanceIfMissing ?? false,
      launchIfStopped: true,
      signal,
    })
  } else {
    info = normalizeMuMuInfo(await getMuMuInfo(runner, mumu.managerPath, instanceIndex, { signal }))
    if (!info?.androidStarted) {
      throw helperError('EMULATOR_NOT_RUNNING', 'MuMu 实例未运行', { instanceIndex })
    }
  }
  const adbPath = mumu.adbPath
  if (!adbPath) throw helperError('ADB_NOT_FOUND', '未找到 MuMu 自带 ADB')
  if (!info.address) throw helperError('ADB_ADDRESS_MISSING', 'MuMu 实例没有 ADB 地址')
  await adbConnect(runner, adbPath, info.address, { signal })
  const address = await selectAdbDevice(runner, adbPath, info.address, { signal })
  return { mumu, info, adbPath, address, instanceIndex }
}

export async function collectStatus({ config, stateStore, runner, signal } = {}) {
  const consent = (await stateStore.readConsent()) ?? null
  const effectiveConsent = consent ?? defaultConsent()
  const state = await stateStore.readState()
  const [maa, mumu] = await Promise.all([
    detectMaa({ config, state, runner, signal }),
    detectMuMu({ config, state, runner, signal }),
  ])

  let emulatorInfo = null
  let adb = null
  let game = null
  if (mumu.found && mumu.managerPath) {
    try {
      const info = await getMuMuInfo(runner, mumu.managerPath, effectiveConsent.emulator.instanceIndex, { signal })
      emulatorInfo = normalizeMuMuInfo(info)
    } catch (error) {
      emulatorInfo = { error: error?.message ?? String(error) }
    }
  }

  if (mumu.adbPath) {
    try {
      const devices = await adbDevices(runner, mumu.adbPath, { signal })
      adb = { adbPath: mumu.adbPath, devices }
      const preferred = emulatorInfo?.address
        ? devices.find(device => device.serial === emulatorInfo.address && device.state === 'device')
        : devices.find(device => device.state === 'device')
      if (preferred) {
        const deviceInfo = await getDeviceInfo(runner, mumu.adbPath, preferred.serial, { signal })
        adb.device = deviceInfo
        const packageName = GAME_CLIENTS[effectiveConsent.game.client]?.packageName
        if (packageName) {
          game = {
            client: effectiveConsent.game.client,
            packageName,
            installed: await isPackageInstalled(runner, mumu.adbPath, preferred.serial, packageName, { signal }),
            foreground: deviceInfo.foregroundPackage,
          }
        }
      }
    } catch (error) {
      adb = { adbPath: mumu.adbPath, error: error?.message ?? String(error) }
    }
  }

  const freeDisk = await getFreeDiskBytes(stateStore.dataDir)
  return {
    generatedAt: new Date().toISOString(),
    platformSupported: platformSupported(),
    os: getOsInfo(),
    freeDiskBytes: freeDisk,
    freeDisk: freeDisk === null ? null : formatBytes(freeDisk),
    consent: {
      accepted: Boolean(consent?.acceptedAt),
      acceptedAt: consent?.acceptedAt ?? null,
      path: stateStore.consentFile,
    },
    state: {
      dataDir: stateStore.dataDir,
      maaInstallRoot: state.maaInstallRoot ?? null,
      maaVersion: state.maaVersion ?? null,
      mumuRoot: state.mumuRoot ?? null,
    },
    maa: {
      found: maa.found,
      root: maa.root,
      version: maa.version ?? null,
      supportedVersion: maa.supportedVersion ?? false,
      running: maa.running,
      configFile: maa.configFile ?? null,
      configExists: maa.configExists ?? false,
      config: maa.config,
      processes: maa.processes,
    },
    emulator: {
      found: mumu.found,
      label: mumu.label,
      root: mumu.root,
      managerPath: mumu.managerPath,
      adbPath: mumu.adbPath,
      running: mumu.running,
      info: emulatorInfo,
    },
    adb,
    game,
  }
}
