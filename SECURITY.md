# Security Policy

## Supported versions

Security fixes are applied to the latest `0.1.x` release line.

## Reporting a vulnerability

Please do **not** open a public issue for a vulnerability.

Use GitHub's private vulnerability reporting for this repository:

1. Open the repository's **Security** tab.
2. Select **Report a vulnerability**.
3. Include affected versions, reproduction steps, impact, and any suggested fix.

If private reporting is unavailable, contact the maintainer through the GitHub
profile linked from the repository rather than disclosing details in an issue.

## Sensitive-data guidance

When reporting a problem, redact:

- GitHub, DeepSeek, MAA, emulator, or game credentials
- authorization codes and cookies
- account identifiers that are not necessary to reproduce the issue
- screenshots containing private account or device information
- absolute local paths containing a user name

The plugin is designed to keep credentials out of its state files. It never
asks for a game account password and never automates login, payment, gacha,
account binding, or verification challenges.
