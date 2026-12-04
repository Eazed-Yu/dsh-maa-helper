// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePngDimensions, parseWmSize } from '../src/adb.js'

test('parseWmSize prefers override and normalizes landscape', () => {
  const parsed = parseWmSize('Physical size: 1440x2560\nOverride size: 1920x1080\n')
  assert.deepEqual(parsed, {
    width: 1920,
    height: 1080,
    landscapeWidth: 1920,
    landscapeHeight: 1080,
    ratio: 16 / 9,
    source: 'override',
  })
})

test('parsePngDimensions validates PNG signature and IHDR dimensions', () => {
  const buffer = Buffer.alloc(24)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buffer, 0)
  buffer.writeUInt32BE(1280, 16)
  buffer.writeUInt32BE(720, 20)
  assert.deepEqual(parsePngDimensions(buffer), { width: 1280, height: 720 })
  buffer[0] = 0
  assert.equal(parsePngDimensions(buffer), null)
})
