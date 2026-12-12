# Decisions log

Choices agents made on the owner's behalf, newest first. One line each: date, decision, why, PR or issue.

- 2026-12-12: In #2 (PR #19), a bare 'yes' or 'haan, aa gaye' at the ambulance confirm question no longer hands over. The confirm line in all 8 languages now asks the family to say 'the ambulance is here'. Why: issue #2 requires a crew or ambulance word; the cost is one extra spoken phrase at handover.
- 2026-12-12: PR #16 (#6) leaves ETAs unlabelled when /api/config has no netMinuteMs (web and server ship together, so it can't happen in practice), and shows an English 'demo' tag on the coach chips in every language (not spoken, so lines.ts doesn't apply).
- 2026-12-12: #4, #3 and #8 all edit apps/web/src/lib/runtime.ts, so they run one at a time in ranked order (#4, #3, #8) after #15 (web tests) merges, per the CLAUDE.md parallel-work rule.
- 2026-12-12: The owner approved a narrow AppArmor rule letting only /usr/bin/bwrap use user namespaces, so Codex's sandbox now works here. From now on, second opinions use the gstack /codex skill (sandboxed, read-only) instead of Orca's Codex agent, which runs with sandbox and approvals bypassed. Reviews already running on PRs #14 and #16 finish as they are.
- 2026-12-12: Acceptance bar for loanword matching (#1): the loanword path must be at least as strict as main's native-word path; equally permissive native-path gaps are recorded as pre-existing rather than widening #1's scope.
- 2026-12-12: The gstack /codex sandbox (bwrap) can't start in this container. Second opinions: PR #12 via read-only `codex exec` with the diff inline; PR #14 onward via an Orca Codex worker in its own read-only review worktree. GSTACK_CODEX_NO_SANDBOX was not turned on.
- 2026-12-12: PR #12 (#5) merges without the `.env.example` lines; the six RATE_* names go into #9 instead, which waits on a needs-owner issue because the `Read(./.env.*)` deny rule also blocks `.env.example`. Why: not bypassing a secrets rule without the owner.
- 2026-12-12: Owner approved overnight work on all 8 ranked fixes plus `.env.example` and web lib tests, with automatic merges (label `automerge`, CI must pass) and no deploy freeze. Setup PR.
