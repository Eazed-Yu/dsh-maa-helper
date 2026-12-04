// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { Config, inject, name } from '../src/index.js'
import { registerTools } from '../src/tools.js'

test('plugin exports a valid DSH config and required service injection', () => {
  assert.equal(name, 'maa-helper')
  assert.deepEqual(inject, ['tools', 'subprocess'])
  const config = Config({})
  assert.equal(config.maa.channel, 'stable')
  assert.equal(config.emulator.vendor, 'mumu')
  assert.equal(config.emulator.instanceIndex, 0)
})

test('registers the complete first-version tool surface', () => {
  const registered = []
  const ctx = {
    tools: { register(definition) { registered.push(definition) } },
    get() { return undefined },
  }
  const runtime = {
    config: Config({}),
    stateStore: {},
    runner: {},
    activeSetupJobId: null,
  }
  registerTools(ctx, runtime)
  assert.deepEqual(registered.map(tool => tool.name).sort(), [
    'maa_checklist',
    'maa_config',
    'maa_consent',
    'maa_device',
    'maa_launch',
    'maa_logs',
    'maa_screenshot',
    'maa_setup',
    'maa_status',
  ])
  for (const tool of registered) {
    assert.equal(typeof tool.execute, 'function')
    assert.ok(tool.parameters)
    assert.ok(tool.output?.schema)
    assert.equal(typeof tool.output.render, 'function')
  }
})
