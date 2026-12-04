// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseContentDispositionFilename,
  selectMaaReleaseAsset,
  validateDownloadUrl,
} from '../src/download.js'

test('download URL policy accepts official hosts and rejects others', () => {
  assert.equal(
    validateDownloadUrl('https://api.maa.plus/MaaAssistantArknights/api/version/stable.json').hostname,
    'api.maa.plus',
  )
  assert.throws(
    () => validateDownloadUrl('https://evil.example.com/maa.zip'),
    error => error.code === 'DOWNLOAD_HOST_BLOCKED',
  )
  assert.throws(
    () => validateDownloadUrl('http://api.maa.plus/file.zip'),
    error => error.code === 'DOWNLOAD_URL_INSECURE',
  )
})

test('selects the Windows x64 MAA asset', () => {
  const manifest = {
    version: 'v6.23.3',
    details: {
      assets: [
        { name: 'MAA-v6.23.3-linux-x86_64.tar.gz', size: 1, browser_download_url: 'https://github.com/a' },
        { name: 'MAA-v6.23.3-win-x64.zip', size: 150000000, browser_download_url: 'https://github.com/b', digest: 'sha256:abc' },
        { name: 'MAA-v6.23.3-win-arm64.zip', size: 2, browser_download_url: 'https://github.com/c' },
      ],
    },
  }
  const asset = selectMaaReleaseAsset(manifest)
  assert.equal(asset.name, 'MAA-v6.23.3-win-x64.zip')
  assert.equal(asset.size, 150000000)
  assert.equal(asset.sha256, null)
})

test('parses Content-Disposition filenames', () => {
  assert.equal(parseContentDispositionFilename('attachment; filename="MAA.zip"'), 'MAA.zip')
  assert.equal(parseContentDispositionFilename("attachment; filename*=UTF-8''MAA%20v1.zip"), 'MAA v1.zip')
})
