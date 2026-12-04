// SPDX-License-Identifier: AGPL-3.0-only
import { GiB } from './constants.js'
import { helperError } from './errors.js'

export const CLIENT_VALUES = ['official-cn', 'bilibili', 'yostar-en', 'yostar-jp', 'yostar-kr', 'txwy']
export const EMULATOR_VALUES = ['mumu']
export const GAME_SOURCE_VALUES = ['official', 'local-apk', 'store-assisted', 'none']
export const ANDROID_VERSION_VALUES = [12, 15]
export const RESOLUTION_VALUES = ['1920x1080', '1280x720', 'keep-current']

export function defaultConsent() {
  return {
    version: 1,
    acceptedAt: null,
    platform: 'windows-x64',
    installMode: 'reuse-or-install',
    emulator: {
      vendor: 'mumu',
      reuseExisting: true,
      installIfMissing: true,
      createInstanceIfMissing: true,
      androidVersion: 12,
      resolution: '1920x1080',
      instanceIndex: 0,
      allowUac: true,
      acceptVendorEula: true,
      modifyEmulatorSettings: true,
    },
    game: {
      client: 'official-cn',
      source: 'official',
      apkPath: null,
      installIfMissing: true,
      launchAfterInstall: true,
      stopAtLogin: true,
      storeCredentials: false,
    },
    adb: {
      diagnostics: true,
      install: true,
      lifecycle: true,
      input: false,
      dangerous: false,
    },
    maa: {
      mode: 'reuse-or-install',
      channel: 'stable',
      modifyConfig: true,
      requireClosedForWrite: true,
      autoRestart: true,
      launchAfterSetup: true,
    },
    network: {
      allowDownloads: true,
      useDshProxy: true,
      allowThirdPartyMirrors: false,
      maxSingleDownloadBytes: 8 * GiB,
      minFreeDiskBytes: 15 * GiB,
    },
    privacy: {
      screenshotToModel: true,
      readLogs: true,
      redactSecrets: true,
      externalUpload: false,
    },
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function mergeKnown(defaults, override, prefix, issues) {
  if (override === undefined) return structuredClone(defaults)
  if (!isPlainObject(override)) {
    issues.push(`${prefix || 'consent'} must be an object`)
    return structuredClone(defaults)
  }
  const result = structuredClone(defaults)
  for (const key of Object.keys(override)) {
    if (!(key in defaults)) {
      issues.push(`unknown consent field: ${prefix ? `${prefix}.` : ''}${key}`)
      continue
    }
    const current = defaults[key]
    const next = override[key]
    if (isPlainObject(current)) {
      result[key] = mergeKnown(current, next, prefix ? `${prefix}.${key}` : key, issues)
    } else {
      result[key] = next
    }
  }
  return result
}

function assertBoolean(value, path, issues) {
  if (typeof value !== 'boolean') issues.push(`${path} must be a boolean`)
}

function assertEnum(value, allowed, path, issues) {
  if (!allowed.includes(value)) issues.push(`${path} must be one of: ${allowed.join(', ')}`)
}

function assertNumber(value, path, issues, { min = 0 } = {}) {
  if (!Number.isFinite(value) || value < min) issues.push(`${path} must be a number >= ${min}`)
}

export function validateConsent(input) {
  const issues = []
  const merged = mergeKnown(defaultConsent(), input ?? {}, '', issues)
  if (merged.version !== 1) issues.push('version must be 1')
  if (merged.platform !== 'windows-x64') issues.push('platform must be windows-x64')
  assertEnum(merged.installMode, ['reuse-or-install', 'install-new', 'reuse-only'], 'installMode', issues)

  assertEnum(merged.emulator.vendor, EMULATOR_VALUES, 'emulator.vendor', issues)
  assertBoolean(merged.emulator.reuseExisting, 'emulator.reuseExisting', issues)
  assertBoolean(merged.emulator.installIfMissing, 'emulator.installIfMissing', issues)
  assertBoolean(merged.emulator.createInstanceIfMissing, 'emulator.createInstanceIfMissing', issues)
  assertEnum(merged.emulator.androidVersion, ANDROID_VERSION_VALUES, 'emulator.androidVersion', issues)
  assertEnum(merged.emulator.resolution, RESOLUTION_VALUES, 'emulator.resolution', issues)
  if (!Number.isInteger(merged.emulator.instanceIndex) || merged.emulator.instanceIndex < 0) {
    issues.push('emulator.instanceIndex must be a non-negative integer')
  }
  assertBoolean(merged.emulator.allowUac, 'emulator.allowUac', issues)
  assertBoolean(merged.emulator.acceptVendorEula, 'emulator.acceptVendorEula', issues)
  assertBoolean(merged.emulator.modifyEmulatorSettings, 'emulator.modifyEmulatorSettings', issues)

  assertEnum(merged.game.client, CLIENT_VALUES, 'game.client', issues)
  assertEnum(merged.game.source, GAME_SOURCE_VALUES, 'game.source', issues)
  if (merged.game.apkPath !== null && typeof merged.game.apkPath !== 'string') {
    issues.push('game.apkPath must be a string or null')
  }
  if (merged.game.source === 'local-apk' && !merged.game.apkPath) {
    issues.push('game.apkPath is required when game.source is local-apk')
  }
  assertBoolean(merged.game.installIfMissing, 'game.installIfMissing', issues)
  assertBoolean(merged.game.launchAfterInstall, 'game.launchAfterInstall', issues)
  assertBoolean(merged.game.stopAtLogin, 'game.stopAtLogin', issues)
  if (merged.game.storeCredentials !== false) issues.push('game.storeCredentials must remain false')

  for (const key of ['diagnostics', 'install', 'lifecycle', 'input', 'dangerous']) {
    assertBoolean(merged.adb[key], `adb.${key}`, issues)
  }
  if (merged.adb.dangerous) issues.push('adb.dangerous is reserved and must remain false in v1')
  if (merged.adb.input && !merged.adb.lifecycle) {
    issues.push('adb.input requires adb.lifecycle because input actions must be able to launch the target app')
  }

  assertEnum(merged.maa.mode, ['reuse-or-install', 'install-new', 'reuse-only'], 'maa.mode', issues)
  assertEnum(merged.maa.channel, ['stable'], 'maa.channel', issues)
  for (const key of ['modifyConfig', 'requireClosedForWrite', 'autoRestart', 'launchAfterSetup']) {
    assertBoolean(merged.maa[key], `maa.${key}`, issues)
  }
  if (!merged.maa.requireClosedForWrite) issues.push('maa.requireClosedForWrite must remain true')

  assertBoolean(merged.network.allowDownloads, 'network.allowDownloads', issues)
  assertBoolean(merged.network.useDshProxy, 'network.useDshProxy', issues)
  assertBoolean(merged.network.allowThirdPartyMirrors, 'network.allowThirdPartyMirrors', issues)
  assertNumber(merged.network.maxSingleDownloadBytes, 'network.maxSingleDownloadBytes', issues, { min: 1 })
  assertNumber(merged.network.minFreeDiskBytes, 'network.minFreeDiskBytes', issues, { min: 1 })

  assertBoolean(merged.privacy.screenshotToModel, 'privacy.screenshotToModel', issues)
  assertBoolean(merged.privacy.readLogs, 'privacy.readLogs', issues)
  assertBoolean(merged.privacy.redactSecrets, 'privacy.redactSecrets', issues)
  if (merged.privacy.externalUpload !== false) issues.push('privacy.externalUpload must remain false')

  if (issues.length > 0) {
    throw helperError('CONSENT_INVALID', '安装清单存在无效项', { issues })
  }
  return merged
}

export function acceptedConsent(input) {
  const consent = validateConsent(input)
  return {
    ...consent,
    acceptedAt: new Date().toISOString(),
    platform: 'windows-x64',
  }
}

export function renderChecklistMarkdown({ detected, currentConsent } = {}) {
  const current = currentConsent ?? defaultConsent()
  const detectedLines = []
  if (detected) {
    detectedLines.push(`- 系统：${detected.os?.label ?? '未知'}`)
    detectedLines.push(`- MAA：${detected.maa?.found ? `${detected.maa.version ?? "未知版本"} @ ${detected.maa.root}${detected.maa.running ? '（运行中）' : ''}` : '未检测到'}`)
    detectedLines.push(`- 模拟器：${detected.emulator?.found ? `${detected.emulator.label}（${detected.emulator.root}）` : '未检测到'}`)
    detectedLines.push(`- ADB 设备：${detected.adb?.devices?.length ? detected.adb.devices.join('、') : '未连接'}`)
    detectedLines.push(`- 游戏：${detected.game?.installed ? `${detected.game.label} 已安装` : '未检测到'}`)
    detectedLines.push(`- 安装清单：${currentConsent ? `已保存（${currentConsent.acceptedAt ?? '未知时间'}）` : '尚未确认'}`)
  }

  return `# MAA Helper v1 安装清单

这是**一次性的安装授权**。确认后，插件只会在下列范围内执行；超出范围会停止并返回需要用户处理的事项。

## 自动检测

${detectedLines.length ? detectedLines.join('\n') : '- 尚未运行检测'}

## 我的默认方案

- 平台：Windows x64
- MAA：优先复用，缺失时安装官方 stable GUI，修改 MAA 前必须关闭 MAA
- 模拟器：MuMu；优先复用现有实例；缺失时下载官方安装器
- 游戏：官服；优先从官方入口下载 APK；安装完成后启动并停在登录界面
- ADB：允许诊断、安装 APK、启动/关闭应用；默认不开放 tap/swipe/text
- 网络：允许官方 HTTPS 下载，使用 DSH 的进程级代理策略
- 隐私：允许截图给用户和当前模型诊断；日志脱敏；不上传到插件作者服务器

## 需要确认

1. 安装模式
   - [x] 优先复用现有 MAA / 模拟器
   - [ ] 全新安装
2. 模拟器
   - 厂商：${current.emulator.vendor}
   - 复用现有：${current.emulator.reuseExisting ? '是' : '否'}
   - 缺失时安装：${current.emulator.installIfMissing ? '是' : '否'}
   - Android 版本：${current.emulator.androidVersion}
   - 分辨率：${current.emulator.resolution}
   - 允许 UAC：${current.emulator.allowUac ? '是' : '否'}
   - 接受厂商协议：${current.emulator.acceptVendorEula ? '是' : '否'}
3. 游戏
   - 客户端：${current.game.client}
   - 来源：${current.game.source}
   - 缺失时安装：${current.game.installIfMissing ? '是' : '否'}
   - 安装后启动：${current.game.launchAfterInstall ? '是' : '否'}
   - 停在登录界面：${current.game.stopAtLogin ? '是' : '否'}
   - 保存游戏账号密码：否（固定）
4. ADB 权限
   - 诊断：${current.adb.diagnostics ? '是' : '否'}
   - 安装 APK：${current.adb.install ? '是' : '否'}
   - 启动/关闭应用：${current.adb.lifecycle ? '是' : '否'}
   - 点击/滑动/输入：${current.adb.input ? '是' : '否'}
   - 卸载/清数据/危险操作：否（v1 固定）
5. MAA 配置
   - 允许修改配置：${current.maa.modifyConfig ? '是' : '否'}
   - 修改前关闭 MAA：是（固定）
   - 修改后重启：${current.maa.autoRestart ? '是' : '否'}
   - 安装完成后启动 MAA：${current.maa.launchAfterSetup ? '是' : '否'}
6. 下载与隐私
   - 允许下载：${current.network.allowDownloads ? '是' : '否'}
   - 单次下载上限：${Math.round(current.network.maxSingleDownloadBytes / GiB)} GiB
   - 最低剩余空间：${Math.round(current.network.minFreeDiskBytes / GiB)} GiB
   - 截图发送给当前模型：${current.privacy.screenshotToModel ? '是' : '否'}
   - 读取 MAA 日志：${current.privacy.readLogs ? '是' : '否'}
   - 日志脱敏：${current.privacy.redactSecrets ? '是' : '否'}

## 固定停止条件

- 未确认清单
- 下载来源不在白名单
- 用户拒绝 UAC 或厂商协议
- 磁盘空间不足
- 模拟器或 ADB 无法连接
- 游戏安装失败
- 需要账号密码、验证码、实名认证或支付
- MAA 版本或配置结构不受支持

确认默认项请调用 \`maa_consent\`，参数 \`acceptDefaults: true\`。
如需修改，请通过 \`overrides\` 传入 JSON 覆盖项。`
}
