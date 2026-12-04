// SPDX-License-Identifier: AGPL-3.0-only
import os from 'node:os'
import path from 'node:path'

export const GiB = 1024 ** 3
export const MiB = 1024 ** 2

export const MAA_OFFICIAL_REPO = 'MaaAssistantArknights/MaaAssistantArknights'
export const MAA_RELEASE_MANIFEST_URL =
  'https://api.maa.plus/MaaAssistantArknights/api/version/stable.json'
export const MAA_RELEASE_MANIFEST_FALLBACK_URL =
  'https://github.com/MaaAssistantArknights/MaaRelease/raw/main/MaaAssistantArknights/api/version/stable.json'
export const MUMU_DOWNLOAD_URL = 'https://mumu.nie.netease.com/api/dl/win?channel=gw_win'
export const GAME_OFFICIAL_CN_DOWNLOAD_URL =
  'https://ak.hypergryph.com/downloads/android_lastest'

export const GAME_CLIENTS = {
  'official-cn': {
    label: '官服',
    configValue: 'Official',
    packageName: 'com.hypergryph.arknights',
    startActivity: 'com.u8.sdk.U8UnityContext',
  },
  bilibili: {
    label: 'B 服',
    configValue: 'Bilibili',
    packageName: 'com.hypergryph.arknights.bilibili',
    startActivity: 'com.u8.sdk.U8UnityContext',
  },
  'yostar-en': {
    label: 'EN 服',
    configValue: 'EN',
    packageName: 'com.YoStarEN.Arknights',
    startActivity: 'com.u8.sdk.U8UnityContext',
  },
  'yostar-jp': {
    label: 'JP 服',
    configValue: 'JP',
    packageName: 'com.YoStarJP.Arknights',
    startActivity: 'com.u8.sdk.U8UnityContext',
  },
  'yostar-kr': {
    label: 'KR 服',
    configValue: 'KR',
    packageName: 'com.YoStarKR.Arknights',
    startActivity: 'com.u8.sdk.U8UnityContext',
  },
  txwy: {
    label: '台服',
    configValue: 'Txwy',
    packageName: 'tw.txwy.and.arknights',
    startActivity: 'com.u8.sdk.U8UnityContext',
  },
}

export const EMULATORS = {
  mumu: {
    label: 'MuMu 模拟器',
    connectConfig: 'MuMuEmulator12',
    defaultInstanceIndex: 0,
    androidVersion: 12,
    defaultResolution: '1920x1080',
  },
}

export const MUMU_PROCESS_NAMES = [
  'MuMuNxMain',
  'MuMuNxDevice',
  'MuMuNxService',
  'MuMuRemoteService',
  'MuMuVMMHeadless',
  'MuMuVMMSVC',
]

export const MAA_PROCESS_NAMES = ['MAA']

export const PROCESS_QUERY_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$names = @(${MAA_PROCESS_NAMES.concat(MUMU_PROCESS_NAMES, ['dnplayer', 'HD-Player', 'Nox', 'MEmu']).map(n => `'${n}'`).join(', ')})
$result = Get-CimInstance Win32_Process | Where-Object {
  $n = $_.Name
  if (-not $n) { return $false }
  $base = $n -replace '\\.exe$', ''
  $names -contains $base
} | ForEach-Object {
  [pscustomobject]@{
    pid = [int]$_.ProcessId
    name = $_.Name
    path = $_.ExecutablePath
    commandLine = $_.CommandLine
  }
}
@($result) | ConvertTo-Json -Compress -Depth 5
`.trim()

export const MUMU_REGISTRY_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$roots = @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
$apps = Get-ItemProperty $roots | Where-Object { $_.DisplayName -match 'MuMu' } | ForEach-Object {
  [pscustomobject]@{
    displayName = $_.DisplayName
    displayVersion = $_.DisplayVersion
    installLocation = $_.InstallLocation
    uninstallString = $_.UninstallString
  }
}
@($apps) | ConvertTo-Json -Compress -Depth 4
`.trim()

export const MAA_REGISTRY_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$roots = @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
$apps = Get-ItemProperty $roots | Where-Object { $_.DisplayName -match 'MAA|MaaAssistantArknights' } | ForEach-Object {
  [pscustomobject]@{
    displayName = $_.DisplayName
    displayVersion = $_.DisplayVersion
    installLocation = $_.InstallLocation
    uninstallString = $_.UninstallString
  }
}
@($apps) | ConvertTo-Json -Compress -Depth 4
`.trim()

export const WINDOWS_PROXY_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$p = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
[pscustomobject]@{ enabled = [int]$p.ProxyEnable; server = [string]$p.ProxyServer } | ConvertTo-Json -Compress
`.trim()

/**
 * Hosts we will contact for downloads. Redirects are checked against this list.
 * Official MAA release manifests also publish known mirrors; only the domains
 * below are accepted so a compromised manifest cannot redirect arbitrary code.
 */
export const DOWNLOAD_HOST_ALLOWLIST = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'raw.githubusercontent.com',
  'api.maa.plus',
  'api2.maa.plus',
  's3.maa-org.net',
  'agent.imgg.dev',
  'maa.r2.imgg.dev',
  'ak.hypergryph.com',
  'launcher.hypergryph.com',
  'ak.hycdn.cn',
  'mumu.163.com',
  'mumu.nie.netease.com',
  'adl.netease.com',
  'a11.gdl.netease.com',
  'dl.google.com',
])

export function defaultInstallRoot() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'Programs', 'MaaAssistantArknights')
  }
  return path.join(os.homedir(), '.local', 'share', 'MaaAssistantArknights')
}

export function isWindows() {
  return process.platform === 'win32'
}

export const MAA_SHORTCUT_SCRIPT = String.raw`
$ErrorActionPreference='SilentlyContinue'
$ws=New-Object -ComObject WScript.Shell
$dirs=@((Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),(Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'))
$r=@()
foreach($d in $dirs){Get-ChildItem -LiteralPath $d -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {$s=$ws.CreateShortcut($_.FullName); if($s.TargetPath -match '(?i)MAA\.exe$'){$r += [pscustomobject]@{targetPath=$s.TargetPath}}}}
@($r) | ConvertTo-Json -Compress -Depth 3
`.trim()
