English | [中文](README.md)

# MAA Helper for DeepSeek Harness

MAA Helper is a Windows x64 DSH plugin that installs and configures MAA GUI,
provisions a MuMu emulator instance, installs the official CN Arknights client,
connects through MuMu ADB, safely patches MAA GUI settings, and returns
screenshots plus diagnostics to the agent.

## Safety model

- The plugin never installs anything on load.
- A one-time checklist must be accepted with `maa_consent` before `maa_setup`.
- MAA configuration writes require MAA to be stopped and always produce a backup.
- MAA GUI's internal `gui.new.json` is treated as a versioned implementation
  contract, not a public API. Only a curated field set is modified.
- Downloads use HTTPS plus a host allowlist and bounded file sizes/resumable
  caching.
- ADB input operations are disabled unless the checklist explicitly enables
  them.
- The plugin never stores game credentials and never automates login, payments,
  gacha, account binding, or verification challenges.

## First use

1. Call `maa_checklist` to show the environment and authorization checklist.
2. Call `maa_consent` with `acceptDefaults: true`, or supply `overrides`.
3. Call `maa_setup`. It starts a background job by default.
4. Read the job with the host's `job_output` tool.

## Tools

| Tool | Purpose |
|---|---|
| `maa_checklist` | Read-only environment survey and consent checklist |
| `maa_consent` | Persist a one-time consent record |
| `maa_status` | Read-only MAA/MuMu/ADB/game status |
| `maa_setup` | Full setup workflow in a background job |
| `maa_screenshot` | Capture a PNG and return it as a multimodal tool result when allowed |
| `maa_device` | Bounded ADB operations: status, package list, APK install, app lifecycle, optional input |
| `maa_config` | Read/patch/restore curated MAA GUI connection settings |
| `maa_launch` | Launch MAA, MuMu, or the installed game |
| `maa_logs` | Tail redacted MAA logs |

## Requirements

- Windows 10/11 x64
- DSH 0.2.2-rc.5 or compatible 0.2.x
- MuMu emulator for full automatic provisioning
- Official CN Arknights client for automatic game download

## Development

```powershell
npm install
npm test
```

The package is a DSH bundle. Install into a profile with:

```powershell
dsh plugin --profile <profile> add .
```

## Development safety

The development workstation may already contain a real MAA installation, a
running MuMu instance, and user game data. Do not run `maa_setup`, MAA installer
tests, or emulator settings tests against those paths during routine plugin
development. Use synthetic MAA config fixtures, temporary directories, or a
separate disposable Windows VM.

`maa_checklist`, `maa_status`, and `maa_config get` are read-only. They may
inspect existing installations but must not write to them. Mutating tests must
target copies or fixtures unless the user explicitly asks for an end-to-end run
on their own installation.

## Discovery and compatibility

MAA discovery checks an explicit config path, the saved plugin state, running
processes, uninstall registry entries, and Windows Start Menu shortcuts. This
allows an already-installed portable MAA to be reused without installing a
second copy.

The first config adapter supports MAA 6.20 through 6.x (`ConfigVersion: 1`)
only. Unknown versions remain read-only and `maa_config patch` fails closed.
All config writes require MAA to be stopped, are diffed, backed up under
`$DSH_HOME/maa-helper/backups`, and are published with a temporary file plus
rename.

## Project policies

- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)
- [Changelog](CHANGELOG.md)

## License

AGPL-3.0-only. MAA and maa-cli are separate upstream projects with their own
licenses and terms. This plugin downloads official releases at runtime and does
not redistribute their binaries.
