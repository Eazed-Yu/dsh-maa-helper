// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { GAME_CLIENTS, EMULATORS } from './constants.js'
import { helperError } from './errors.js'
import { ensureDir, readJson, writeTextAtomic } from './util.js'

export function maaConfigPath(root) {
  return path.join(root, 'config', 'gui.new.json')
}

export async function readMaaGuiConfig(root) {
  const file = maaConfigPath(root)
  const config = await readJson(file, null)
  if (!config) throw helperError('MAA_CONFIG_MISSING', 'MAA 配置文件不存在', { file })
  return { config, file }
}

function ensureObject(parent, key, fullPath) {
  if (parent[key] === undefined || parent[key] === null) parent[key] = {}
  if (typeof parent[key] !== 'object' || Array.isArray(parent[key])) {
    throw helperError('MAA_CONFIG_SHAPE_UNSUPPORTED', 'MAA 配置结构与预期不符', { path: fullPath })
  }
  return parent[key]
}

export function patchMaaGuiConfig(config, {
  adbPath,
  address,
  emulatorRoot,
  instanceIndex,
  emulatorVendor = 'mumu',
  client = 'official-cn',
  touchMode = 'MiniTouch',
  enableMuMuExtras = true,
  autoDetect = false,
} = {}) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw helperError('MAA_CONFIG_SHAPE_UNSUPPORTED', 'MAA 配置根对象无效')
  }
  const configVersion = config.ConfigVersion
  if (configVersion !== undefined && configVersion !== 1) {
    throw helperError('MAA_CONFIG_VERSION_UNSUPPORTED', `MAA 配置版本 ${configVersion} 不受支持`, {
      supported: [1],
      actual: configVersion,
    })
  }
  if (!config.Configurations || typeof config.Configurations !== 'object' || Array.isArray(config.Configurations)) {
    throw helperError('MAA_CONFIG_SHAPE_UNSUPPORTED', 'MAA 配置缺少 Configurations')
  }
  const current = typeof config.Current === 'string' && config.Current ? config.Current : 'Default'
  const profile = ensureObject(config.Configurations, current, `Configurations.${current}`)
  const gui = ensureObject(profile, 'Gui', `Configurations.${current}.Gui`)
  const connect = ensureObject(gui, 'ConnectSettings', `Configurations.${current}.Gui.ConnectSettings`)

  if (typeof adbPath === 'string' && adbPath) connect.AdbPath = adbPath
  if (typeof address === 'string' && address) connect.Address = address
  connect.Config = EMULATORS[emulatorVendor]?.connectConfig ?? 'MuMuEmulator12'
  connect.AutoDetect = autoDetect
  connect.AlwaysAutoDetect = false
  connect.TouchMode = touchMode

  const extras = ensureObject(connect, 'Extras', `Configurations.${current}.Gui.ConnectSettings.Extras`)
  const mumu = ensureObject(extras, 'MuMuEmulator12', `Configurations.${current}.Gui.ConnectSettings.Extras.MuMuEmulator12`)
  mumu.IsEnabled = enableMuMuExtras
  if (emulatorRoot) mumu.EmulatorPath = emulatorRoot
  mumu.InstanceIndex = Number(instanceIndex) || 0
  mumu.EnableBridgeConnection = false

  const runtime = ensureObject(gui, 'RuntimeSettings', `Configurations.${current}.Gui.RuntimeSettings`)
  const clientInfo = GAME_CLIENTS[client]
  if (!clientInfo) throw helperError('GAME_CLIENT_UNSUPPORTED', `不支持的客户端：${client}`)
  runtime.ClientType = clientInfo.configValue
  runtime.StartGame = true

  return {
    current,
    config,
    summary: {
      adbPath: connect.AdbPath ?? null,
      address: connect.Address ?? null,
      connectionConfig: connect.Config ?? null,
      touchMode: connect.TouchMode ?? null,
      clientType: runtime.ClientType ?? null,
      muMuExtrasEnabled: mumu.IsEnabled === true,
    },
  }
}

function collectDiff(before, after, base = '', output = []) {
  if (Object.is(before, after)) return output
  if (Array.isArray(before) || Array.isArray(after)) {
    if (JSON.stringify(before) !== JSON.stringify(after)) output.push({ path: base || '$', before, after })
    return output
  }
  const beforeObject = before && typeof before === 'object'
  const afterObject = after && typeof after === 'object'
  if (beforeObject && afterObject) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    for (const key of keys) {
      collectDiff(before[key], after[key], base ? `${base}.${key}` : key, output)
    }
    return output
  }
  output.push({ path: base || '$', before, after })
  return output
}

function timestampName(date = new Date()) {
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

export async function writeMaaGuiConfigAtomic(root, config, backupsDir) {
  const file = maaConfigPath(root)
  const text = `${JSON.stringify(config, null, 2)}\n`
  await ensureDir(path.dirname(file))
  let backup = null
  try {
    const previous = await fs.readFile(file, 'utf8')
    await ensureDir(backupsDir)
    backup = path.join(backupsDir, `${timestampName()}-gui.new.json`)
    await fs.writeFile(backup, previous, 'utf8')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const temp = path.join(path.dirname(file), `.gui.new.json.${process.pid}.${Date.now()}.tmp`)
  const handle = await fs.open(temp, 'w')
  try {
    await handle.writeFile(text, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  await fs.rename(temp, file)
  return { file, backup, bytes: Buffer.byteLength(text) }
}

export async function applyMaaConnectionSettings({
  root,
  backupsDir,
  options,
} = {}) {
  const { config, file } = await readMaaGuiConfig(root)
  const before = structuredClone(config)
  const patched = patchMaaGuiConfig(config, options)
  const diff = collectDiff(before, patched.config)
  const written = await writeMaaGuiConfigAtomic(root, patched.config, backupsDir)
  return {
    file,
    backup: written.backup,
    current: patched.current,
    summary: patched.summary,
    diff,
  }
}

export async function tailMaaLogs(root, { maxLines = 200 } = {}) {
  const files = {
    gui: path.join(root, 'debug', 'gui.log'),
    core: path.join(root, 'debug', 'asst.log'),
  }
  const result = {}
  for (const [key, file] of Object.entries(files)) {
    try {
      const text = await fs.readFile(file, 'utf8')
      const lines = text.split(/\r?\n/)
      result[key] = {
        file,
        lines: lines.slice(Math.max(0, lines.length - maxLines)),
        truncated: lines.length > maxLines,
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      result[key] = { file, lines: [], truncated: false, missing: true }
    }
  }
  return result
}
