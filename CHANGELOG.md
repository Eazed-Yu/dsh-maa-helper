# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Chinese README as the primary project entry point.
- Chinese tutorial, implementation guide, and testing guide.
- Documentation index and English README language switch.

### Planned

- Additional emulator adapters
- Additional Arknights client download sources
- Optional MAA GUI remote-control integration for task execution
- End-to-end fixture harness isolated from real user installations

## [0.1.0] - 2026-12-04

### Added

- Chat-driven one-time setup checklist and consent storage.
- MAA detection through configuration, processes, registry, and Start Menu shortcuts.
- Official stable MAA download and safe Windows ZIP extraction.
- Curated MAA `gui.new.json` connection configuration with backup, diff, restore,
  version gate, and atomic publication.
- MuMu instance detection, launch, resolution configuration, and ADB connection.
- Official CN Arknights APK download and installation through MuMuManager or ADB.
- Screenshot capture as a multimodal tool result.
- Bounded ADB diagnostics, APK install, app lifecycle, and opt-in input actions.
- Redacted MAA log tailing.
- Background setup jobs with progress and cancellation.

### Security

- HTTPS download-host allowlist and archive path validation.
- No automatic installation on plugin load.
- ADB input and dangerous actions disabled by default.
- No game credential storage and no automated login or payment flows.
