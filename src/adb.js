// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { parseJsonLoose, poll, sleep } from './util.js'
import { helperError } from './errors.js'
import { MiB } from './constants.js'

function adbArgs(adbPath, address, args) {
  return [adbPath, ...(address ? ['-s', address] : []), ...args]
}

export async function adbDevices(runner, adbPath, { signal } = {}) {
  const result = await runner.run([adbPath, 'devices', '-l'], { timeoutMs: 20_000, signal })
  if (result.exitCode !== 0) {
    throw helperError('ADB_DEVICES_FAILED', 'adb devices 执行失败', {
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
    })
  }
  const devices = []
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = line.match(/^(\S+)\s+(device|offline|unauthorized|bootloader|recovery)(?:\s+(.*))?$/)
    if (!match) continue
    const properties = {}
    for (const part of (match[3] ?? '').split(/\s+/)) {
      const index = part.indexOf(':')
      if (index > 0) properties[part.slice(0, index)] = part.slice(index + 1)
    }
    devices.push({ serial: match[1], state: match[2], properties })
  }
  return devices
}

export async function adbConnect(runner, adbPath, address, { signal } = {}) {
  let result
  if (address.includes(':') && !address.startsWith('emulator-')) {
    // A restarted MuMu instance commonly leaves a stale offline transport.
    // Disconnect first so "already connected" cannot mask the offline state.
    await runner.run([adbPath, 'disconnect', address], { timeoutMs: 15_000, signal }).catch(() => {})
    result = await runner.run([adbPath, 'connect', address], { timeoutMs: 20_000, signal })
    if (result.exitCode !== 0 || /cannot|failed|unable/i.test(`${result.stdout}\n${result.stderr}`)) {
      throw helperError('ADB_CONNECT_FAILED', `无法连接 ADB 设备 ${address}`, {
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
      })
    }
  }
  return result
}

export async function adbGetState(runner, adbPath, address, { signal } = {}) {
  const result = await runner.run(adbArgs(adbPath, address, ['get-state']), { timeoutMs: 15_000, signal })
  return result.exitCode === 0 ? result.stdout.trim() : null
}

export async function waitForAdbDevice(runner, adbPath, address, { signal, timeoutMs = 60_000 } = {}) {
  return poll(async () => {
    const state = await adbGetState(runner, adbPath, address, { signal })
    return state === 'device' ? state : undefined
  }, { timeoutMs, intervalMs: 1000, signal })
}

export async function adbShell(runner, adbPath, address, args, options = {}) {
  return runner.run(adbArgs(adbPath, address, ['shell', ...args]), {
    timeoutMs: options.timeoutMs ?? 20_000,
    signal: options.signal,
    maxBytes: options.maxBytes ?? 4 * 1024 * 1024,
  })
}

export async function adbExecOut(runner, adbPath, address, args, options = {}) {
  return runner.runBuffer(adbArgs(adbPath, address, ['exec-out', ...args]), {
    timeoutMs: options.timeoutMs ?? 30_000,
    signal: options.signal,
    maxBytes: options.maxBytes ?? 4 * 1024 * 1024,
  })
}

export function parseWmSize(text) {
  if (!text) return null
  const override = [...text.matchAll(/Override size:\s*(\d+)x(\d+)/gi)].pop()
  const physical = [...text.matchAll(/Physical size:\s*(\d+)x(\d+)/gi)].pop()
  const match = override ?? physical
  if (!match) return null
  const width = Number(match[1])
  const height = Number(match[2])
  return {
    width,
    height,
    landscapeWidth: Math.max(width, height),
    landscapeHeight: Math.min(width, height),
    ratio: Math.max(width, height) / Math.min(width, height),
    source: override ? 'override' : 'physical',
  }
}

export async function getDeviceInfo(runner, adbPath, address, { signal } = {}) {
  const sizeResult = await adbShell(runner, adbPath, address, ['wm', 'size'], { signal })
  const densityResult = await adbShell(runner, adbPath, address, ['wm', 'density'], { signal })
  const releaseResult = await adbShell(runner, adbPath, address, ['getprop', 'ro.build.version.release'], { signal })
  const sdkResult = await adbShell(runner, adbPath, address, ['getprop', 'ro.build.version.sdk'], { signal })
  const modelResult = await adbShell(runner, adbPath, address, ['getprop', 'ro.product.model'], { signal })
  const focus = await getForegroundPackage(runner, adbPath, address, { signal })
  const size = parseWmSize(sizeResult.stdout)
  return {
    serial: address,
    state: await adbGetState(runner, adbPath, address, { signal }),
    size,
    rawSize: sizeResult.stdout.trim(),
    density: densityResult.stdout.trim(),
    androidRelease: releaseResult.stdout.trim(),
    androidSdk: sdkResult.stdout.trim(),
    model: modelResult.stdout.trim(),
    foregroundPackage: focus,
    resolutionWarning: size && Math.abs(size.ratio - 16 / 9) > 0.03
      ? `当前物理分辨率为 ${size.width}x${size.height}，不是 16:9；若截图尺寸异常请在模拟器设置中调整为 1920x1080。`
      : null,
  }
}

export async function isPackageInstalled(runner, adbPath, address, packageName, { signal } = {}) {
  const result = await adbShell(runner, adbPath, address, ['pm', 'path', packageName], { signal })
  return result.exitCode === 0 && result.stdout.includes('package:')
}

export async function getForegroundPackage(runner, adbPath, address, { signal } = {}) {
  const result = await adbShell(runner, adbPath, address, ['dumpsys', 'activity', 'activities'], {
    signal,
    timeoutMs: 30_000,
    maxBytes: 8 * MiB,
  })
  if (result.exitCode !== 0) return null
  const text = result.stdout
  const patterns = [
    /topResumedActivity=ActivityRecord\{[^}]*?\s+([A-Za-z0-9._]+)\/[A-Za-z0-9.$_]+/,
    /mResumedActivity:\s*ActivityRecord\{[^}]*?\s+([A-Za-z0-9._]+)\/[A-Za-z0-9.$_]+/,
    /mFocusedApp=ActivityRecord\{[^}]*?\s+([A-Za-z0-9._]+)\/[A-Za-z0-9.$_]+/,
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match?.[1]) return match[1]
  }
  return null
}

export async function launchPackage(runner, adbPath, address, packageName, startActivity, { signal } = {}) {
  let result = await adbShell(
    runner,
    adbPath,
    address,
    ['am', 'start', '-n', `${packageName}/${startActivity}`],
    { signal, timeoutMs: 30_000 },
  )
  if (result.exitCode !== 0 || /Error|Exception/i.test(`${result.stdout}\n${result.stderr}`)) {
    result = await adbShell(
      runner,
      adbPath,
      address,
      ['monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'],
      { signal, timeoutMs: 30_000 },
    )
  }
  if (result.exitCode !== 0) {
    throw helperError('ADB_LAUNCH_FAILED', `无法启动 ${packageName}`, {
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
    })
  }
  return result
}

export async function forceStopPackage(runner, adbPath, address, packageName, { signal } = {}) {
  return adbShell(runner, adbPath, address, ['am', 'force-stop', packageName], { signal })
}

export async function installApkWithAdb(runner, adbPath, address, apkPath, { signal, timeoutMs = 30 * 60_000 } = {}) {
  const result = await runner.run(
    adbArgs(adbPath, address, ['install', '-r', '-d', apkPath]),
    { signal, timeoutMs, maxBytes: 4 * MiB, graceMs: 10_000 },
  )
  if (result.exitCode !== 0 || !/Success/i.test(`${result.stdout}\n${result.stderr}`)) {
    throw helperError('ADB_APK_INSTALL_FAILED', 'ADB 安装 APK 失败', {
      exitCode: result.exitCode,
      stdout: result.stdout?.slice(-8000),
      stderr: result.stderr?.slice(-8000),
    })
  }
  return result
}

export function parsePngDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return null
  const signature = buffer.subarray(0, 8)
  if (!signature.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return null
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  if (!width || !height) return null
  return { width, height }
}

async function pullScreenshotFallback(runner, adbPath, address, { signal } = {}) {
  const os = await import('node:os')
  const devicePath = '/sdcard/maa-helper-screenshot.png'
  const localPath = path.join(os.tmpdir(), `maa-helper-screenshot-${process.pid}-${Date.now()}.png`)
  try {
    await adbShell(runner, adbPath, address, ['screencap', '-p', devicePath], { signal, timeoutMs: 30_000 })
    const result = await runner.run(
      adbArgs(adbPath, address, ['pull', devicePath, localPath]),
      { signal, timeoutMs: 60_000, maxBytes: 4 * MiB },
    )
    if (result.exitCode !== 0) {
      throw helperError('ADB_SCREENSHOT_FAILED', 'ADB 截图失败', {
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
      })
    }
    return await fs.readFile(localPath)
  } finally {
    await fs.rm(localPath, { force: true }).catch(() => {})
    await adbShell(runner, adbPath, address, ['rm', '-f', devicePath], { signal }).catch(() => {})
  }
}

export async function captureScreenshot(runner, adbPath, address, outputPath, { signal } = {}) {
  let buffer
  try {
    const result = await adbExecOut(runner, adbPath, address, ['screencap', '-p'], { signal })
    if (result.exitCode !== 0) throw new Error(result.stderr || 'adb exec-out failed')
    buffer = result.stdoutBuffer
  } catch {
    buffer = await pullScreenshotFallback(runner, adbPath, address, { signal })
  }
  const dimensions = parsePngDimensions(buffer)
  if (!dimensions) {
    throw helperError('ADB_SCREENSHOT_INVALID', 'ADB 返回的截图不是有效 PNG', {
      bytes: buffer?.length ?? 0,
    })
  }
  if (outputPath) {
    await fs.mkdir(path.dirname(outputPath), { recursive: true })
    await fs.writeFile(outputPath, buffer)
  }
  return { buffer, ...dimensions, path: outputPath }
}

export async function tap(runner, adbPath, address, x, y, { signal } = {}) {
  return adbShell(runner, adbPath, address, ['input', 'tap', String(Math.trunc(x)), String(Math.trunc(y))], { signal })
}

export async function swipe(runner, adbPath, address, x1, y1, x2, y2, durationMs = 300, { signal } = {}) {
  return adbShell(
    runner,
    adbPath,
    address,
    ['input', 'swipe', String(Math.trunc(x1)), String(Math.trunc(y1)), String(Math.trunc(x2)), String(Math.trunc(y2)), String(Math.trunc(durationMs))],
    { signal },
  )
}

export async function inputText(runner, adbPath, address, text, { signal } = {}) {
  const escaped = String(text).replaceAll(' ', '%s')
  return adbShell(runner, adbPath, address, ['input', 'text', escaped], { signal })
}

export async function keyEvent(runner, adbPath, address, keyCode, { signal } = {}) {
  return adbShell(runner, adbPath, address, ['input', 'keyevent', String(keyCode)], { signal })
}

export async function waitForBoot(runner, adbPath, address, { signal, timeoutMs = 120_000 } = {}) {
  return poll(async () => {
    const result = await adbShell(runner, adbPath, address, ['getprop', 'sys.boot_completed'], { signal })
    return result.stdout.trim() === '1' ? true : undefined
  }, { timeoutMs, intervalMs: 2000, signal })
}

export async function adbVersion(runner, adbPath, { signal } = {}) {
  const result = await runner.run([adbPath, 'version'], { timeoutMs: 15_000, signal })
  return result.exitCode === 0 ? result.stdout.trim() : null
}

export async function selectAdbDevice(runner, adbPath, preferredAddress, { signal } = {}) {
  if (preferredAddress) {
    await adbConnect(runner, adbPath, preferredAddress, { signal })
    await waitForAdbDevice(runner, adbPath, preferredAddress, { signal, timeoutMs: 30_000 })
    return preferredAddress
  }
  const devices = (await adbDevices(runner, adbPath, { signal })).filter(device => device.state === 'device')
  if (devices.length === 0) throw helperError('ADB_NO_DEVICE', '没有可用的 ADB 设备')
  return devices[0].serial
}
