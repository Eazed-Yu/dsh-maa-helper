// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { detectMaa, detectMuMu, getFreeDiskBytes, platformSupported } from './detect.js'
import { helperError, MaaHelperError } from './errors.js'
import { installMaa, ensureMaaGuiConfig, launchMaa } from './maa-install.js'
import { applyMaaConnectionSettings, tailMaaLogs } from './maa-config.js'
import { ensureMuMuReady } from './emulator.js'
import { adbConnect, captureScreenshot, getDeviceInfo, selectAdbDevice, waitForAdbDevice } from './adb.js'
import { ensureGameInstalled } from './game.js'
import { formatBytes } from './util.js'

function step(onProgress, label) {
  onProgress(`== ${label} ==`)
}

export async function runSetupWorkflow({
  config,
  stateStore,
  runner,
  consent,
  force = false,
  signal,
  onProgress = () => {},
} = {}) {
  if (!platformSupported()) {
    throw helperError('PLATFORM_UNSUPPORTED', 'MAA Helper v1 仅支持 Windows x64', {
      platform: process.platform,
      arch: process.arch,
    })
  }
  if (!consent?.acceptedAt) {
    throw helperError('MAA_CONSENT_REQUIRED', '尚未确认安装清单，不能启动自动安装')
  }

  const report = {
    status: 'in_progress',
    startedAt: new Date().toISOString(),
    steps: [],
    needsUserAction: [],
  }
  const addStep = (name, result) => {
    report.steps.push({ name, completedAt: new Date().toISOString(), status: result?.status ?? 'ok' })
  }

  step(onProgress, '检测系统与已有安装')
  let state = await stateStore.readState()
  let maa = await detectMaa({ config, state, runner, signal })
  let mumu = await detectMuMu({ config, state, runner, signal })
  const system = {
    platform: process.platform,
    arch: process.arch,
    freeDiskBytes: await getFreeDiskBytes(stateStore.dataDir),
  }
  report.detected = {
    maa: maa.found ? { root: maa.root, version: maa.version, supportedVersion: maa.supportedVersion, running: maa.running, config: maa.config } : { found: false },
    emulator: mumu.found ? { root: mumu.root, managerPath: mumu.managerPath, adbPath: mumu.adbPath } : { found: false },
    system,
  }
  addStep('detect', report.detected)

  step(onProgress, '安装或复用 MAA')
  const maaInstall = await installMaa({
    config,
    stateStore,
    runner,
    consent,
    signal,
    onProgress,
    force,
  })
  addStep('maa-install', maaInstall)
  maa = await detectMaa({ config, state: await stateStore.readState(), runner, signal })
  if (!maa.found) throw helperError('MAA_INSTALL_VERIFY_FAILED', 'MAA 安装后仍未检测到有效安装')
  report.maa = {
    root: maa.root,
    version: maa.version,
    installStatus: maaInstall.status,
    version: maaInstall.release?.version ?? (await stateStore.readState()).maaVersion ?? null,
  }

  step(onProgress, '检查 MAA 配置文件')
  let configInit
  try {
    configInit = await ensureMaaGuiConfig({
      root: maa.root,
      runner,
      signal,
      onProgress,
    })
  } catch (error) {
    if (error instanceof MaaHelperError && ['MAA_MUST_BE_CLOSED', 'MAA_CONFIG_INIT_FAILED'].includes(error.code)) {
      report.needsUserAction.push({
        code: error.code,
        message: error.message,
        details: error.details ?? null,
      })
      report.status = 'needs_user_action'
      report.finishedAt = new Date().toISOString()
      return report
    }
    throw error
  }
  addStep('maa-config-init', configInit)

  step(onProgress, '准备 MuMu 模拟器')
  const emulator = await ensureMuMuReady({
    config,
    stateStore,
    runner,
    consent,
    signal,
    onProgress,
  })
  addStep('emulator', emulator)
  if (emulator.status === 'needs_user_action') {
    report.needsUserAction.push({
      code: 'EMULATOR_USER_ACTION_REQUIRED',
      message: '需要完成 MuMu 安装器的交互步骤',
      details: emulator,
    })
    report.status = 'needs_user_action'
    report.finishedAt = new Date().toISOString()
    return report
  }
  report.emulator = {
    root: emulator.detected?.root ?? null,
    instanceIndex: consent.emulator.instanceIndex,
    address: emulator.info?.address ?? null,
    androidVersion: emulator.info?.androidVersion ?? null,
    resolution: emulator.resolution ?? null,
  }

  step(onProgress, '连接 MuMu ADB')
  const adbPath = emulator.detected.adbPath ?? mumu.adbPath
  const address = emulator.info.address
  if (!adbPath) throw helperError('ADB_NOT_FOUND', '未找到 MuMu 自带 ADB')
  if (!address) throw helperError('ADB_ADDRESS_MISSING', 'MuMu 实例没有 ADB 地址')
  await adbConnect(runner, adbPath, address, { signal })
  const serial = await selectAdbDevice(runner, adbPath, address, { signal })
  await waitForAdbDevice(runner, adbPath, serial, { signal, timeoutMs: 60_000 })
  const device = await getDeviceInfo(runner, adbPath, serial, { signal })
  report.adb = { adbPath, address: serial, device }
  addStep('adb', report.adb)

  step(onProgress, '检测/安装明日方舟')
  let game
  try {
    game = await ensureGameInstalled({
      runner,
      consent,
      stateStore,
      adbPath,
      address: serial,
      mumuManagerPath: emulator.detected.managerPath,
      instanceIndex: consent.emulator.instanceIndex,
      client: consent.game.client,
      signal,
      onProgress,
    })
  } catch (error) {
    if (error instanceof MaaHelperError && ['GAME_DOWNLOAD_DISABLED', 'GAME_SOURCE_UNSUPPORTED', 'GAME_APK_TOO_LARGE', 'DISK_SPACE_LOW'].includes(error.code)) {
      report.needsUserAction.push({
        code: error.code,
        message: error.message,
        details: error.details ?? null,
      })
      game = { status: 'needs_user_action', reason: error.code }
    } else {
      throw error
    }
  }
  addStep('game', game)
  report.game = { status: game?.status ?? null, packageName: game?.packageName ?? null, label: game?.label ?? null, installed: game?.installed ?? (game?.status === 'reused'), launched: game?.launched ?? false }
  if (game?.status === 'needs_user_action') {
    report.needsUserAction.push({
      code: 'GAME_USER_ACTION_REQUIRED',
      message: '游戏尚未安装或不适合自动安装',
      details: game,
    })
  }

  step(onProgress, '等待 MAA 关闭并写入连接配置')
  const maaNow = await detectMaa({ config, state: await stateStore.readState(), runner, signal })
  if (maaNow.running) {
    report.needsUserAction.push({
      code: 'MAA_MUST_BE_CLOSED_FOR_CONFIG',
      message: 'MAA 正在运行，必须关闭 MAA 后才能安全写入配置',
      details: { processes: maaNow.processes },
    })
    report.status = 'needs_user_action'
    report.finishedAt = new Date().toISOString()
    return report
  }
  if (!maaNow.supportedVersion) {
    report.needsUserAction.push({
      code: 'MAA_VERSION_UNSUPPORTED',
      message: '当前 MAA 版本不在 v1 支持的配置适配范围内，未修改配置',
      details: { version: maaNow.version, supportedRange: '>=6.20.0 <7.0.0' },
    })
    report.status = 'needs_user_action'
    report.finishedAt = new Date().toISOString()
    return report
  }
  if (!consent.maa.modifyConfig) {
    throw helperError('MAA_CONFIG_WRITE_DISABLED', '清单未允许修改 MAA 配置')
  }
  const patched = await applyMaaConnectionSettings({
    root: maa.root,
    backupsDir: stateStore.backupsDir,
    options: {
      adbPath,
      address: serial,
      emulatorRoot: emulator.detected.root,
      instanceIndex: consent.emulator.instanceIndex,
      emulatorVendor: consent.emulator.vendor,
      client: consent.game.client,
      enableMuMuExtras: consent.emulator.vendor === 'mumu',
    },
  })
  addStep('maa-config', patched)
  report.maa.config = {
    file: patched.file,
    backup: patched.backup,
    current: patched.current,
    summary: patched.summary,
    diff: patched.diff,
  }

  step(onProgress, '截图验证')
  const screenshotFile = path.join(stateStore.cacheDir, `setup-${Date.now()}.png`)
  const screenshot = await captureScreenshot(runner, adbPath, serial, screenshotFile, { signal })
  report.screenshot = {
    path: screenshot.path,
    width: screenshot.width,
    height: screenshot.height,
    bytes: screenshot.buffer.length,
  }
  addStep('screenshot', report.screenshot)

  if (consent.privacy.readLogs) {
    step(onProgress, '读取 MAA 日志摘要')
    const logs = await tailMaaLogs(maa.root, { maxLines: 20 }).catch(() => null)
    report.logs = logs ? {
      gui: { file: logs.gui.file, lineCount: logs.gui.lines.length, missing: Boolean(logs.gui.missing) },
      core: { file: logs.core.file, lineCount: logs.core.lines.length, missing: Boolean(logs.core.missing) },
      note: '完整日志请调用 maa_logs 工具读取。',
    } : null
  }

  if (consent.maa.launchAfterSetup) {
    step(onProgress, '启动 MAA')
    const pid = await launchMaa(maa.root)
    report.maa.launched = { pid }
  }

  report.status = report.needsUserAction.length > 0 ? 'completed_with_actions' : 'completed'
  report.finishedAt = new Date().toISOString()
  report.summary = {
    maaRoot: maa.root,
    configFile: patched.file,
    configBackup: patched.backup,
    emulator: consent.emulator.vendor,
    instanceIndex: consent.emulator.instanceIndex,
    adbPath,
    adbAddress: serial,
    game: game?.status ?? 'unknown',
    screenshot: screenshotFile,
    freeDisk: formatBytes((await getFreeDiskBytes(stateStore.dataDir)) ?? 0),
  }
  return report
}
