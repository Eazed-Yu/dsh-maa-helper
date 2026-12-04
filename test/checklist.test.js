// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  acceptedConsent,
  defaultConsent,
  renderChecklistMarkdown,
  validateConsent,
} from '../src/checklist.js'

test('default consent is valid and gets an acceptance timestamp', () => {
  const defaults = defaultConsent()
  assert.equal(defaults.emulator.vendor, 'mumu')
  assert.equal(defaults.emulator.resolution, '1920x1080')
  assert.equal(defaults.game.client, 'official-cn')
  assert.equal(defaults.game.storeCredentials, false)
  assert.equal(defaults.adb.input, false)
  const accepted = acceptedConsent({})
  assert.ok(accepted.acceptedAt)
  assert.equal(validateConsent(accepted).game.source, 'official')
})

test('consent overrides merge and unknown fields fail', () => {
  const accepted = acceptedConsent({ adb: { input: true }, emulator: { instanceIndex: 2 } })
  assert.equal(accepted.adb.input, true)
  assert.equal(accepted.emulator.instanceIndex, 2)
  assert.throws(
    () => validateConsent({ unknown: true }),
    error => error.code === 'CONSENT_INVALID' && error.details.issues.some(issue => issue.includes('unknown')),
  )
})

test('dangerous ADB consent is rejected in v1', () => {
  assert.throws(
    () => validateConsent({ adb: { dangerous: true } }),
    error => error.code === 'CONSENT_INVALID',
  )
})

test('checklist renders consent and fixed safety boundaries', () => {
  const markdown = renderChecklistMarkdown({ currentConsent: defaultConsent() })
  assert.match(markdown, /MAA Helper v1 安装清单/)
  assert.match(markdown, /保存游戏账号密码：否/)
  assert.match(markdown, /卸载\/清数据\/危险操作：否/)
})
