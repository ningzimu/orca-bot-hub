## Summary

<!-- Briefly explain what changed and why. -->

## Changes

- <!-- Describe key changes -->

## Verification

- [ ] `npm test` passes locally
- [ ] `npm run test:layout` passes (required for UI / i18n / CSS changes)
- [ ] `orca plugin validate .` passes (required for manifest / asset changes; Linux: `orca-ide plugin validate .`)
- [ ] `git diff --check` reports no whitespace errors

## Checklist

- [ ] Both `en` and `zh-CN` strings are updated in `src/i18n.mjs` (if UI text changed)
- [ ] Both `README.md` and `README.zh-CN.md` (and `SECURITY.md` if applicable) reflect any settings, permission, CLI, or behavior changes
- [ ] Any new or updated visual assets have MIT-compatible rights and are documented in `docs/ASSETS.md`
- [ ] No real chat data, personal paths, machine names, credentials, or unredacted screenshots are included
