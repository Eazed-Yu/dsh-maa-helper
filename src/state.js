// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { readJson, writeJsonAtomic, ensureDir } from './util.js'

export function resolveDataDir(config = {}) {
  const configured = config.dataDir?.trim?.()
  if (configured) return path.resolve(configured)
  return path.join(resolveDshHome(), 'maa-helper')
}

export class StateStore {
  constructor(config = {}) {
    this.dataDir = resolveDataDir(config)
    this.cacheDir = path.join(this.dataDir, 'cache')
    this.downloadsDir = path.join(this.dataDir, 'downloads')
    this.backupsDir = path.join(this.dataDir, 'backups')
    this.stateFile = path.join(this.dataDir, 'state.json')
    this.consentFile = path.join(this.dataDir, 'consent.json')
    this.onboardingFile = path.join(this.dataDir, 'onboarding.json')
  }

  async ensure() {
    await Promise.all([
      ensureDir(this.dataDir),
      ensureDir(this.cacheDir),
      ensureDir(this.downloadsDir),
      ensureDir(this.backupsDir),
    ])
  }

  async readState() {
    return (await readJson(this.stateFile, {})) ?? {}
  }

  async writeState(value) {
    await this.ensure()
    await writeJsonAtomic(this.stateFile, value)
  }

  async patchState(patch) {
    const state = await this.readState()
    const next = { ...state, ...patch }
    await this.writeState(next)
    return next
  }

  async readConsent() {
    return (await readJson(this.consentFile, null)) ?? null
  }

  async writeConsent(consent) {
    await this.ensure()
    await writeJsonAtomic(this.consentFile, consent)
  }

  async readOnboarding() {
    return (await readJson(this.onboardingFile, null)) ?? null
  }

  async writeOnboarding(value) {
    await this.ensure()
    await writeJsonAtomic(this.onboardingFile, value)
  }
}
