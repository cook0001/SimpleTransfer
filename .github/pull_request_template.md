## Summary & Root Cause

Describe the problem being solved, the underlying root cause, and what this PR changes.

## Cryptography, Electron & File-Safety Impact

List which security boundaries this change touches (for example: ECDH P-256 / HKDF-SHA-256 / AES-256-GCM AAD / SAS verification, streaming SHA-256 `.part` commit validation, `sanitizeFilename()` / `isPathInsideDir()` path confinement, Electron `contextIsolation` / `preload.cjs` scoping, pinned TLS fingerprint trust, or signaling relay rate/payload limits) and confirm they remain intact.

## Verification

Check every command you ran locally and summarize the real output:

- [ ] `npm run check`
- [ ] `npm test`
- [ ] `npm audit --omit=dev`
- [ ] `python3 .github/scripts/check_agent_policy.py --root .`
- [ ] `python3 -I -W error .github/scripts/test_check_agent_policy.py -v`

**Not verified locally:** (Explicitly state what could not be verified, such as cross-OS Electron installers, live two-device LAN transfer, or Snap builds.)

## AI Assistance Disclosure

State honestly whether an AI coding agent was used to draft, analyze, or modify any part of this PR. If yes, note which parts it assisted with and confirm that you reviewed and understand every changed line.

## Pre-Merge Checklist

- [ ] E2EE/SAS crypto, download path confinement, Electron sandboxing, and zero-storage relay limits remain intact.
- [ ] `AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, and `.github/CODEOWNERS` are intact.
- [ ] Unit/integration tests under `tests/` were added or updated for behavioral changes.
