## Summary

<!-- What changed and why? -->

## User flows affected

- [ ] Checklist / consent
- [ ] MAA install or detection
- [ ] MAA config read/write/restore
- [ ] Emulator provisioning
- [ ] Game download/install
- [ ] ADB operations
- [ ] Screenshot or logs
- [ ] Packaging or documentation only

## Safety review

- [ ] No credentials, tokens, screenshots, logs, APKs, or emulator data are committed.
- [ ] Mutating tests use temporary directories or fixtures.
- [ ] New downloads use the HTTPS host allowlist and bounded sizes.
- [ ] ADB input or other high-impact actions remain opt-in.
- [ ] Existing-user MAA configuration is preserved unless explicitly modified.
- [ ] Unknown MAA config fields and unsupported versions fail closed.

## Testing

<!-- Commands, fixture coverage, or manual checks. Include redacted evidence only. -->
