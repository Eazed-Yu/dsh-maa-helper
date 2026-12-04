// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeMuMuInfo } from '../src/mumu.js'

test('normalizes MuMuManager instance info', () => {
  const info = normalizeMuMuInfo({
    adb_host_ip: '127.0.0.1',
    adb_port: 16384,
    android_version: '12.0',
    is_android_started: true,
    is_process_started: true,
    player_state: 'start_finished',
    hyperv_enabled: true,
    vt_enabled: true,
    index: '0',
    name: 'MuMu安卓设备',
    error_code: 0,
  })
  assert.equal(info.address, '127.0.0.1:16384')
  assert.equal(info.androidVersion, '12.0')
  assert.equal(info.androidStarted, true)
  assert.equal(info.playerState, 'start_finished')
})

test('rejects non-object MuMu info', () => {
  assert.equal(normalizeMuMuInfo(null), null)
  assert.equal(normalizeMuMuInfo([]), null)
})

import { isSupportedMaaVersion, parseMaaVersion } from '../src/detect.js'

test('parses and gates MAA versions', () => {
  assert.equal(parseMaaVersion('6.23.3'), '6.23.3')
  assert.equal(parseMaaVersion('v6.23.3-1.gabcdef'), '6.23.3')
  assert.equal(isSupportedMaaVersion('6.23.3'), true)
  assert.equal(isSupportedMaaVersion('6.19.9'), false)
  assert.equal(isSupportedMaaVersion('7.0.0'), false)
  assert.equal(isSupportedMaaVersion(null), false)
})
