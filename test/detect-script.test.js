// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { MAA_SHORTCUT_SCRIPT } from '../src/constants.js'

test('MAA shortcut discovery keeps Windows paths and regex backslashes intact', () => {
  assert.match(MAA_SHORTCUT_SCRIPT, /Microsoft\\Windows\\Start Menu\\Programs/)
  assert.match(MAA_SHORTCUT_SCRIPT, /MAA\\\.exe\$/)
  assert.doesNotMatch(MAA_SHORTCUT_SCRIPT, /MicrosoftWindowsStart MenuPrograms/)
})
