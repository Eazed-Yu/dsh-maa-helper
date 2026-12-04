// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { promises as fs } from 'node:fs'
import {
  applyMaaConnectionSettings,
  patchMaaGuiConfig,
  readMaaGuiConfig,
  writeMaaGuiConfigAtomic,
} from '../src/maa-config.js'

function sampleConfig() {
  return {
    ConfigVersion: 1,
    Current: 'Default',
    Configurations: {
      Default: {
        Gui: {
          ConnectSettings: {
            AdbPath: 'old-adb.exe',
            Address: '127.0.0.1:5555',
            Config: 'General',
            AutoDetect: true,
            TouchMode: 'MiniTouch',
            Extras: {
              MuMuEmulator12: { IsEnabled: false, EmulatorPath: '', EnableBridgeConnection: false, InstanceIndex: 0 },
            },
          },
          RuntimeSettings: { ClientType: 'Bilibili', StartGame: true },
        },
        TaskQueue: [{ '$type': 'StartUpTask', IsEnable: true }],
        UnknownFutureSection: { keep: 'me' },
      },
    },
    Gui: { WindowTitlePrefix: 'future-global-value' },
  }
}

test('patch preserves unknown fields and writes curated MuMu connection values', () => {
  const before = sampleConfig()
  const result = patchMaaGuiConfig(before, {
    adbPath: 'D:\\MuMu\\adb.exe',
    address: '127.0.0.1:16384',
    emulatorRoot: 'D:\\MuMu',
    instanceIndex: 0,
    client: 'official-cn',
    enableMuMuExtras: true,
  })
  const profile = result.config.Configurations.Default
  assert.equal(profile.Gui.ConnectSettings.AdbPath, 'D:\\MuMu\\adb.exe')
  assert.equal(profile.Gui.ConnectSettings.Address, '127.0.0.1:16384')
  assert.equal(profile.Gui.ConnectSettings.Config, 'MuMuEmulator12')
  assert.equal(profile.Gui.ConnectSettings.AutoDetect, false)
  assert.equal(profile.Gui.ConnectSettings.Extras.MuMuEmulator12.IsEnabled, true)
  assert.equal(profile.Gui.ConnectSettings.Extras.MuMuEmulator12.EmulatorPath, 'D:\\MuMu')
  assert.equal(profile.Gui.RuntimeSettings.ClientType, 'Official')
  assert.deepEqual(profile.UnknownFutureSection, { keep: 'me' })
  assert.equal(result.config.Gui.WindowTitlePrefix, 'future-global-value')
})

test('unsupported config versions fail closed', () => {
  const config = sampleConfig()
  config.ConfigVersion = 2
  assert.throws(
    () => patchMaaGuiConfig(config, { adbPath: 'adb', address: '127.0.0.1:1' }),
    error => error.code === 'MAA_CONFIG_VERSION_UNSUPPORTED',
  )
})

test('atomic write creates a backup and valid JSON', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maa-helper-config-'))
  const backups = path.join(root, 'backups')
  const config = sampleConfig()
  await fs.mkdir(path.join(root, 'config'), { recursive: true })
  await fs.writeFile(path.join(root, 'config', 'gui.new.json'), JSON.stringify(config), 'utf8')
  const result = await writeMaaGuiConfigAtomic(root, config, backups)
  assert.ok(result.backup)
  const backupText = await fs.readFile(result.backup, 'utf8')
  assert.equal(JSON.parse(backupText).Current, 'Default')
  const parsed = await readMaaGuiConfig(root)
  assert.equal(parsed.config.ConfigVersion, 1)
})

test('apply connection settings returns a readable diff', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'maa-helper-apply-'))
  await fs.mkdir(path.join(root, 'config'), { recursive: true })
  await fs.writeFile(path.join(root, 'config', 'gui.new.json'), JSON.stringify(sampleConfig(), null, 2), 'utf8')
  const result = await applyMaaConnectionSettings({
    root,
    backupsDir: path.join(root, 'backups'),
    options: { adbPath: 'adb.exe', address: '127.0.0.1:16384', emulatorRoot: 'D:\\MuMu', client: 'official-cn' },
  })
  assert.ok(result.diff.some(change => change.path.endsWith('AdbPath')))
  assert.ok(result.diff.some(change => change.path.endsWith('ClientType')))
})
