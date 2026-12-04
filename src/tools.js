// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { GAME_CLIENTS } from './constants.js'
import { helperError } from './errors.js'
import {
  acceptedConsent,
  CLIENT_VALUES,
  defaultConsent,
  renderChecklistMarkdown,
  validateConsent,
} from './checklist.js'
import { collectStatus, redactLogText, resolveRunningDevice } from './status.js'
import { detectMaa } from './detect.js'
import { ensureMaaGuiConfig, launchMaa } from './maa-install.js'
import { applyMaaConnectionSettings, maaConfigPath, readMaaGuiConfig, tailMaaLogs } from './maa-config.js'
import { ensureMuMuReady } from './emulator.js'
import { startSetupJob } from './job-runner.js'
import {
  captureScreenshot,
  forceStopPackage,
  getDeviceInfo,
  inputText,
  installApkWithAdb,
  keyEvent,
  launchPackage,
  swipe,
  tap,
  adbShell,
} from './adb.js'
import { formatBytes, ensureDir, writeTextAtomic } from './util.js'
import { runSetupWorkflow } from './workflow.js'

const TOOL_OUTPUT = { type: 'json' }

function jsonText(value, title) {
  return [{ type: 'text', text: `${title ? `${title}\n` : ''}${JSON.stringify(value, null, 2)}` }]
}

async function readRequiredConsent(stateStore) {
  const consent = await stateStore.readConsent()
  if (!consent?.acceptedAt) {
    throw helperError('MAA_CONSENT_REQUIRED', '尚未确认安装清单，请先调用 maa_checklist 和 maa_consent')
  }
  return validateConsent(consent)
}

function assertAllowedPackage(packageName) {
  const allowed = new Set([
    ...Object.values(GAME_CLIENTS).map(info => info.packageName),
    'com.mumu.store',
    'com.android.vending',
  ])
  if (!allowed.has(packageName)) {
    throw helperError('ADB_PACKAGE_BLOCKED', 'v1 只允许操作明日方舟和受支持的模拟器应用商店', { packageName })
  }
}

function resolveGamePackage(args) {
  if (args.client) {
    const info = GAME_CLIENTS[args.client]
    if (!info) throw helperError('GAME_CLIENT_UNSUPPORTED', `不支持的客户端：${args.client}`)
    return { packageName: info.packageName, startActivity: info.startActivity, label: info.label }
  }
  if (args.packageName) {
    assertAllowedPackage(args.packageName)
    return { packageName: args.packageName, startActivity: null, label: args.packageName }
  }
  throw helperError('ADB_PACKAGE_REQUIRED', '需要 client 或 packageName')
}

async function latestBackup(backupsDir) {
  let entries
  try { entries = await fs.readdir(backupsDir, { withFileTypes: true }) } catch { return null }
  const candidates = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('gui.new.json')) continue
    const file = path.join(backupsDir, entry.name)
    const stat = await fs.stat(file)
    candidates.push({ file, mtimeMs: stat.mtimeMs })
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return candidates[0]?.file ?? null
}

function redactConfigDeep(value, key = '') {
  if (Array.isArray(value)) return value.map(item => redactConfigDeep(item, key))
  if (!value || typeof value !== 'object') {
    if (/token|secret|password|passwd|cookie|authorization|credential|sendkey|webhook/i.test(key)) return '[redacted]'
    return value
  }
  const output = {}
  for (const [childKey, childValue] of Object.entries(value)) {
    output[childKey] = redactConfigDeep(childValue, childKey)
  }
  return output
}

export function registerTools(ctx, runtime) {
  const { config, stateStore, runner } = runtime

  const checklistTool = defineTool({
    name: 'maa_checklist',
    description: '显示 MAA Helper 的一次性安装清单和当前环境检测结果。只读，不下载、不安装、不修改配置。开始自动搭建前必须先让用户确认。',
    parameters: {},
    output: {
      schema: TOOL_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: value.markdown }],
    },
    async execute(_args, exec) {
      const status = await collectStatus({ config, stateStore, runner, signal: exec.signal })
      const currentConsent = await stateStore.readConsent()
      const detected = {
        os: status.os,
        maa: status.maa,
        emulator: status.emulator,
        adb: status.adb,
        game: status.game,
      }
      return {
        markdown: renderChecklistMarkdown({ detected, currentConsent }),
        consentAccepted: Boolean(currentConsent?.acceptedAt),
        consentPath: stateStore.consentFile,
        detected,
        defaults: defaultConsent(),
      }
    },
  })
  const consentTool = defineTool({
    name: 'maa_consent',
    description: '保存用户对 MAA Helper 安装清单的一次性授权。用户说按默认时传 acceptDefaults=true；若要修改默认项，传 overrides（JSON 对象）。保存后不会立即下载或安装，仍需调用 maa_setup。',
    parameters: {
      acceptDefaults: { type: 'boolean', description: '接受默认清单' },
      overrides: { type: 'json', description: '覆盖默认清单的局部配置对象' },
      reset: { type: 'boolean', description: '删除已保存的授权' },
    },
    output: {
      schema: TOOL_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: value.markdown ?? JSON.stringify(value, null, 2) }],
    },
    async execute(args) {
      if (args.reset) {
        await fs.rm(stateStore.consentFile, { force: true })
        return { reset: true, consentPath: stateStore.consentFile, markdown: renderChecklistMarkdown({ currentConsent: null }) }
      }
      if (!args.acceptDefaults && args.overrides === undefined) {
        throw helperError('CONSENT_INPUT_REQUIRED', '需要 acceptDefaults=true 或提供 overrides')
      }
      const consent = acceptedConsent(args.overrides ?? {})
      await stateStore.writeConsent(consent)
      return { saved: true, consentPath: stateStore.consentFile, consent, next: '调用 maa_setup 开始自动安装。' }
    },
  })
  const statusTool = defineTool({
    name: 'maa_status',
    description: '只读检查 MAA、MuMu、ADB、设备分辨率和游戏安装状态。不会安装、启动或修改任何内容。',
    parameters: {},
    output: {
      schema: TOOL_OUTPUT,
      render: (_args, value) => jsonText(value, 'MAA Helper 状态'),
    },
    async execute(_args, exec) {
      return await collectStatus({ config, stateStore, runner, signal: exec.signal })
    },
  })
  const setupTool = defineTool({
    name: 'maa_setup',
    description: '按已确认清单执行一键初始化：安装或复用 MAA、准备 MuMu、连接 ADB、下载安装官服游戏、写入 MAA 连接配置并截图验证。默认在后台 job 中运行。',
    parameters: {
      background: { type: 'boolean', default: true, description: '是否作为后台 job 运行，默认 true' },
      force: { type: 'boolean', default: false, description: '允许替换无效的 MAA 安装目录' },
    },
    output: {
      schema: TOOL_OUTPUT,
      render: (_args, value) => {
        if (value.jobId) {
          return [{ type: 'text', text: `MAA Helper 初始化已在后台启动。\njobId: ${value.jobId}\n使用 job_output 查看进度和最终结果；使用 job_kill 取消。` }]
        }
        return jsonText(value, 'MAA Helper 初始化结果')
      },
    },
    async execute(args, exec) {
      const consent = await readRequiredConsent(stateStore)
      if (args.background !== false) {
        const started = startSetupJob({ ctx, runtime, exec, config, stateStore, runner, consent })
        if (started) {
          return { status: started.reused ? 'already_running' : 'started', jobId: started.jobId, reused: started.reused, background: true }
        }
      }
      return await runSetupWorkflow({
        config, stateStore, runner, consent, force: args.force === true, signal: exec.signal, onProgress() {},
      })
    },
  })
  const screenshotTool = defineTool({
    name: 'maa_screenshot',
    description: '通过 MuMu ADB 截取当前模拟器画面，保存 PNG，并在授权允许时把图片作为多模态工具结果返回给模型。用于连接和初始化排查；不会点击或修改游戏。',
    parameters: {
      startIfNeeded: { type: 'boolean', default: false, description: '模拟器未运行时是否允许启动实例' },
    },
    output: {
      schema: TOOL_OUTPUT,
      render: (_args, value) => {
        const blocks = [{ type: 'text', text: `截图完成：${value.width}×${value.height}，${formatBytes(value.bytes)}\n文件：${value.path}\nADB：${value.address}` }]
        if (value.attachment) {
          blocks.push({ type: 'image', attachment: {
            attachmentId: AttachmentId(value.attachment.attachmentId),
            mediaType: value.attachment.mediaType,
            bytes: value.attachment.bytes,
            width: value.attachment.width,
            height: value.attachment.height,
            ...(value.attachment.name ? { name: value.attachment.name } : {}),
          } })
        }
        if (value.attachmentWarning) blocks.push({ type: 'text', text: `图片未附加给模型：${value.attachmentWarning}` })
        return blocks
      },
    },
    async execute(args, exec) {
      const consent = await readRequiredConsent(stateStore)
      const device = await resolveRunningDevice({ config, stateStore, runner, consent, signal: exec.signal, startIfNeeded: args.startIfNeeded === true })
      const outputPath = path.join(stateStore.cacheDir, `screenshot-${Date.now()}.png`)
      await ensureDir(stateStore.cacheDir)
      const shot = await captureScreenshot(runner, device.adbPath, device.address, outputPath, { signal: exec.signal })
      let attachment = null
      let attachmentWarning = null
      if (consent.privacy.screenshotToModel) {
        const attachments = ctx.get('attachments')
        if (attachments?.saveImages) {
          try {
            const refs = await attachments.saveImages([{ data: shot.buffer, mediaType: 'image/png', name: path.basename(outputPath) }])
            attachment = refs[0] ?? null
          } catch (error) {
            attachmentWarning = error?.message ?? String(error)
          }
        } else {
          attachmentWarning = '当前组合没有挂载 attachments 服务'
        }
      }
      return {
        capturedAt: new Date().toISOString(), path: outputPath, width: shot.width, height: shot.height,
        bytes: shot.buffer.length, adbPath: device.adbPath, address: device.address,
        attachment, attachmentWarning, screenshotToModel: Boolean(consent.privacy.screenshotToModel),
      }
    },
  })
  const deviceTool = defineTool({
    name: 'maa_device',
    description: '通过 ADB 对 MuMu 和 v1 允许的应用执行有限操作：状态、应用列表、安装 APK、启动或关闭明日方舟或受支持的模拟器商店，以及在清单明确授权时执行 tap/swipe/text/key。',
    parameters: {
      action: { type: 'string', required: true, enum: ['status', 'list_packages', 'install_apk', 'launch_app', 'stop_app', 'input_tap', 'input_swipe', 'input_text', 'input_key'], description: '要执行的 ADB 操作' },
      startIfNeeded: { type: 'boolean', default: false, description: '模拟器未运行时是否允许启动实例' },
      client: { type: 'string', enum: CLIENT_VALUES, description: '明日方舟客户端' },
      packageName: { type: 'string', description: '受支持的包名；不传时使用 client' },
      apkPath: { type: 'string', description: 'install_apk 使用的本地 APK 路径' },
      x: { type: 'number', description: 'tap/swipe 起点 X' },
      y: { type: 'number', description: 'tap/swipe 起点 Y' },
      x2: { type: 'number', description: 'swipe 终点 X' },
      y2: { type: 'number', description: 'swipe 终点 Y' },
      durationMs: { type: 'number', default: 300, description: 'swipe 时长' },
      text: { type: 'string', description: 'input_text 文本' },
      keyCode: { type: 'integer', description: 'input_key Android keycode' },
    },
    output: {
      schema: TOOL_OUTPUT,
      render: (_args, value) => jsonText(value, 'ADB 操作结果'),
    },
    async execute(args, exec) {
      const consent = await readRequiredConsent(stateStore)
      const device = await resolveRunningDevice({ config, stateStore, runner, consent, signal: exec.signal, startIfNeeded: args.startIfNeeded === true })
      const base = { address: device.address, adbPath: device.adbPath }
      switch (args.action) {
        case 'status': {
          const info = await getDeviceInfo(runner, device.adbPath, device.address, { signal: exec.signal })
          return { ...base, action: args.action, device: info }
        }
        case 'list_packages': {
          const result = await adbShell(runner, device.adbPath, device.address, ['pm', 'list', 'packages'], { signal: exec.signal })
          return { ...base, action: args.action, packages: result.stdout.split(/\r?\n/).map(line => line.replace(/^package:/, '').trim()).filter(Boolean) }
        }
        case 'install_apk': {
          if (!consent.adb.install) throw helperError('ADB_INSTALL_DISABLED', '清单未允许 ADB 安装 APK')
          if (!args.apkPath) throw helperError('ADB_APK_REQUIRED', '缺少 apkPath')
          const apk = path.resolve(args.apkPath)
          const result = await installApkWithAdb(runner, device.adbPath, device.address, apk, { signal: exec.signal })
          return { ...base, action: args.action, apk, output: `${result.stdout}\n${result.stderr}`.trim() }
        }
        case 'launch_app': {
          if (!consent.adb.lifecycle) throw helperError('ADB_LIFECYCLE_DISABLED', '清单未允许启动或关闭应用')
          const game = resolveGamePackage(args)
          if (game.startActivity) {
            await launchPackage(runner, device.adbPath, device.address, game.packageName, game.startActivity, { signal: exec.signal })
          } else {
            const result = await adbShell(runner, device.adbPath, device.address, ['monkey', '-p', game.packageName, '-c', 'android.intent.category.LAUNCHER', '1'], { signal: exec.signal })
            if (result.exitCode !== 0) throw helperError('ADB_LAUNCH_FAILED', 'ADB 启动应用失败', result)
          }
          return { ...base, action: args.action, packageName: game.packageName, label: game.label }
        }
        case 'stop_app': {
          if (!consent.adb.lifecycle) throw helperError('ADB_LIFECYCLE_DISABLED', '清单未允许启动或关闭应用')
          const game = resolveGamePackage(args)
          await forceStopPackage(runner, device.adbPath, device.address, game.packageName, { signal: exec.signal })
          return { ...base, action: args.action, packageName: game.packageName, label: game.label }
        }
        case 'input_tap':
        case 'input_swipe':
        case 'input_text':
        case 'input_key': {
          if (!consent.adb.input) throw helperError('ADB_INPUT_DISABLED', '清单未允许点击、滑动或输入操作')
          if (args.action === 'input_tap') {
            if (!Number.isFinite(args.x) || !Number.isFinite(args.y)) throw helperError('ADB_COORDS_REQUIRED', 'tap 需要 x 和 y')
            await tap(runner, device.adbPath, device.address, args.x, args.y, { signal: exec.signal })
            return { ...base, action: args.action, x: args.x, y: args.y }
          }
          if (args.action === 'input_swipe') {
            if (![args.x, args.y, args.x2, args.y2].every(Number.isFinite)) throw helperError('ADB_COORDS_REQUIRED', 'swipe 需要 x/y/x2/y2')
            await swipe(runner, device.adbPath, device.address, args.x, args.y, args.x2, args.y2, args.durationMs ?? 300, { signal: exec.signal })
            return { ...base, action: args.action, x: args.x, y: args.y, x2: args.x2, y2: args.y2 }
          }
          if (args.action === 'input_text') {
            if (!args.text) throw helperError('ADB_TEXT_REQUIRED', 'input_text 需要 text')
            await inputText(runner, device.adbPath, device.address, args.text, { signal: exec.signal })
            return { ...base, action: args.action, characters: args.text.length }
          }
          if (!Number.isInteger(args.keyCode)) throw helperError('ADB_KEY_REQUIRED', 'input_key 需要 keyCode')
          await keyEvent(runner, device.adbPath, device.address, args.keyCode, { signal: exec.signal })
          return { ...base, action: args.action, keyCode: args.keyCode }
        }
        default:
          throw helperError('ADB_ACTION_UNSUPPORTED', `不支持的 action：${args.action}`)
      }
    },
  })
  const configTool = defineTool({
    name: 'maa_config',
    description: '读取或安全修改 MAA GUI 的当前连接配置。get 返回脱敏摘要和路径；patch 只修改白名单连接字段，要求 MAA 已关闭并自动备份；restore 恢复最近的 MAA Helper 备份。',
    parameters: {
      action: { type: 'string', required: true, enum: ['get', 'patch', 'restore'], description: '配置操作' },
      includeRaw: { type: 'boolean', default: false, description: 'get 时是否返回脱敏后的完整 gui.new.json' },
      backupPath: { type: 'string', description: 'restore 时指定备份文件；不传则使用最近备份' },
      startIfNeeded: { type: 'boolean', default: false, description: 'patch 解析模拟器信息时是否允许启动实例' },
    },
    output: {
      schema: TOOL_OUTPUT,
      render: (_args, value) => jsonText(value, 'MAA 配置操作'),
    },
    async execute(args, exec) {
      const consent = await stateStore.readConsent()
      const detected = await detectMaa({ config, state: await stateStore.readState(), runner, signal: exec.signal })
      if (!detected.found) throw helperError('MAA_NOT_FOUND', '未找到 MAA')
      const configFile = maaConfigPath(detected.root)
      if (args.action === 'get') {
        let parsed = null
        try { parsed = (await readMaaGuiConfig(detected.root)).config } catch {}
        return {
          action: 'get', root: detected.root, configFile, running: detected.running, summary: detected.config,
          ...(args.includeRaw ? { config: parsed ? redactConfigDeep(parsed) : null } : {}),
        }
      }
      if (!consent?.acceptedAt) throw helperError('MAA_CONSENT_REQUIRED', '尚未确认安装清单')
      if (!consent.maa.modifyConfig) throw helperError('MAA_CONFIG_WRITE_DISABLED', '清单未允许修改 MAA 配置')
      if (!detected.supportedVersion) {
        return { action: args.action, status: 'needs_user_action', reason: 'MAA_VERSION_UNSUPPORTED', version: detected.version, supportedRange: '>=6.20.0 <7.0.0' }
      }
      if (detected.running) return { action: args.action, status: 'needs_user_action', reason: 'MAA_MUST_BE_CLOSED', processes: detected.processes }
      if (args.action === 'restore') {
        const backup = args.backupPath ? path.resolve(args.backupPath) : await latestBackup(stateStore.backupsDir)
        if (!backup) throw helperError('MAA_BACKUP_MISSING', '没有可恢复的 MAA 配置备份')
        const text = await fs.readFile(backup, 'utf8')
        let parsed
        try { parsed = JSON.parse(text) } catch (error) {
          throw helperError('MAA_BACKUP_INVALID', '备份文件不是有效 JSON', { backup }, { cause: error })
        }
        const current = await fs.readFile(configFile, 'utf8').catch(() => null)
        let safetyBackup = null
        if (current !== null) {
          await ensureDir(stateStore.backupsDir)
          safetyBackup = path.join(stateStore.backupsDir, `${Date.now()}-before-restore-gui.new.json`)
          await fs.writeFile(safetyBackup, current, 'utf8')
        }
        await writeTextAtomic(configFile, text)
        return { action: 'restore', status: 'restored', backup, safetyBackup, configVersion: parsed.ConfigVersion ?? null }
      }
      let configInit = null
      if (!(await fs.access(configFile).then(() => true).catch(() => false))) {
        configInit = await ensureMaaGuiConfig({ root: detected.root, runner, signal: exec.signal })
      }
      const device = await resolveRunningDevice({ config, stateStore, runner, consent: validateConsent(consent), signal: exec.signal, startIfNeeded: args.startIfNeeded === true })
      const patched = await applyMaaConnectionSettings({
        root: detected.root,
        backupsDir: stateStore.backupsDir,
        options: {
          adbPath: device.adbPath, address: device.address, emulatorRoot: device.mumu.root,
          instanceIndex: device.instanceIndex, emulatorVendor: 'mumu', client: consent.game.client,
          enableMuMuExtras: consent.emulator.vendor === 'mumu',
        },
      })
      return { action: 'patch', status: 'patched', configInit, ...patched }
    },
  })
  const launchTool = defineTool({
    name: 'maa_launch',
    description: '启动 MAA GUI、当前 MuMu 模拟器或已安装的明日方舟。不会自动点击登录、验证码或游戏内界面。',
    parameters: {
      action: { type: 'string', required: true, enum: ['maa', 'emulator', 'game'], description: '要启动的目标' },
      client: { type: 'string', enum: CLIENT_VALUES, description: 'game 目标使用的客户端' },
    },
    output: {
      schema: TOOL_OUTPUT,
      render: (_args, value) => jsonText(value, '启动结果'),
    },
    async execute(args, exec) {
      const consent = await readRequiredConsent(stateStore)
      if (args.action === 'maa') {
        const detected = await detectMaa({ config, state: await stateStore.readState(), runner, signal: exec.signal })
        if (!detected.found) throw helperError('MAA_NOT_FOUND', '未找到 MAA')
        if (detected.running) return { action: 'maa', status: 'already_running', root: detected.root, processes: detected.processes }
        const pid = await launchMaa(detected.root)
        return { action: 'maa', status: 'launched', root: detected.root, pid }
      }
      if (args.action === 'emulator') {
        return { action: 'emulator', ...(await ensureMuMuReady({ config, stateStore, runner, consent, signal: exec.signal })) }
      }
      const device = await resolveRunningDevice({ config, stateStore, runner, consent, signal: exec.signal, startIfNeeded: true })
      const client = args.client ?? consent.game.client
      const info = GAME_CLIENTS[client]
      if (!info) throw helperError('GAME_CLIENT_UNSUPPORTED', `不支持的客户端：${client}`)
      await launchPackage(runner, device.adbPath, device.address, info.packageName, info.startActivity, { signal: exec.signal })
      return { action: 'game', status: 'launched', client, packageName: info.packageName, address: device.address }
    },
  })
  const logsTool = defineTool({
    name: 'maa_logs',
    description: '读取 MAA 的 gui.log 和 asst.log 尾部，并对密码、token、用户目录等敏感内容做基础脱敏。用于诊断连接和初始化问题。',
    parameters: {
      lines: { type: 'integer', default: 80, description: '每个日志返回的最大行数' },
    },
    output: {
      schema: TOOL_OUTPUT,
      render: (_args, value) => jsonText(value, 'MAA 日志'),
    },
    async execute(args, exec) {
      const consent = await readRequiredConsent(stateStore)
      if (!consent.privacy.readLogs) throw helperError('MAA_LOG_READ_DISABLED', '清单未允许读取 MAA 日志')
      const detected = await detectMaa({ config, state: await stateStore.readState(), runner, signal: exec.signal })
      if (!detected.found) throw helperError('MAA_NOT_FOUND', '未找到 MAA')
      const maxLines = Math.max(1, Math.min(Number(args.lines ?? 80), 1000))
      const logs = await tailMaaLogs(detected.root, { maxLines })
      const redacted = {}
      for (const [key, value] of Object.entries(logs)) {
        redacted[key] = { ...value, lines: value.lines.map(redactLogText), text: value.lines.map(redactLogText).join('\n') }
      }
      return { root: detected.root, logs: redacted }
    },
  })

  for (const tool of [checklistTool, consentTool, statusTool, setupTool, screenshotTool, deviceTool, configTool, launchTool, logsTool]) {
    ctx.tools.register(tool)
  }
}
