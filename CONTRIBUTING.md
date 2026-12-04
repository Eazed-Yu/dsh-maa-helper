# Contributing

## Prerequisites

- Windows 10/11 x64
- Node.js 24.9 or newer
- DSH 0.2.x
- MuMu is the only emulator supported by the automatic provisioning path
- Official CN Arknights is the only game client with an official automatic APK path

## Development setup

```powershell
npm install
npm test
npm pack --dry-run
```

This package is a DSH bundle. To test it in an isolated profile:

```powershell
$dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
& $dsh plugin --profile maa-helper-dev add .\maa-helper
& $dsh --profile maa-helper-dev --dump-config-schema
```

## Safety rules for tests

A development machine may contain a real MAA installation, a running emulator,
and game/account data. Routine tests must not mutate them.

- Use temporary directories and synthetic MAA `gui.new.json` fixtures.
- Do not run `maa_setup`, emulator resolution changes, or MAA config writes
  against a real user installation unless the user explicitly asks for it.
- Never commit screenshots, logs, emulator data, APKs, installers, or credentials.
- Test destructive code only against disposable copies or a separate Windows VM.

## Change requirements

- Keep the plugin usable without a custom UI.
- Keep MAA config writes inside the curated field set and preserve unknown fields.
- Add or update tests for behavior changes.
- Update `CHANGELOG.md` for user-visible changes.
- Run `npm test` before opening a pull request.
- Use Conventional Commit style messages when practical.

## Pull requests

Describe:

1. What changed and why.
2. Which user flows are affected.
3. How the change was tested.
4. Whether it changes consent, download, filesystem, or ADB behavior.

Do not include live tokens, private logs, or personal paths in a pull request.
