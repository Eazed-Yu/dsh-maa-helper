// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { redactLogText } from '../src/status.js'

test('redacts credential-shaped log content and user profile names', () => {
  const text = 'password=secret token: abc Bearer deadbeef C:\\Users\\alice\\MAA\\debug\\gui.log'
  const redacted = redactLogText(text)
  assert.doesNotMatch(redacted, /secret|abc|deadbeef|alice/)
  assert.match(redacted, /C:\\Users\\\[user\]/)
})
