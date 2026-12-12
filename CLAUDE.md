# CLAUDE.md

Guidance for every agent working in this repository. Read it fully before starting.

Naadi is a hands-free, multilingual CPR coach plus a simulated rescue network (108 console, responder, ambulance, hospital). It is a finalist in the Scaler x Wispr Flow "India Runs on Voice" hackathon (Healthcare track). Finale: Sun 13 Dec 2026, Bengaluru. The idea and design are fixed: polish and harden, never change what Naadi is.

## Direction on this branch: the agent coach (owner's decision, 12 Dec 2026)

This branch, `agent-coach`, builds a new way into Naadi that the owner approved on 12 Dec 2026: an AI agent that coaches CPR by voice, reached by a phone call and an SMS link. Read `docs/superpowers/specs/2026-12-12-naadi-agent-coach-design.md` before any work here. Plans are in `docs/superpowers/plans/`.

On this branch the following replace the older rules further down, where they conflict:

- **Scope.** The agent coach, its family screens, the phone line and the presenter's "leash" page are in scope. The 108 console, `/demo` and the simulated network are not developed further, and issue #7 is not built.
- **Safety invariant.** Once compressions start, only a confirmed "breathing" or "ambulance crew is here" (or a button press) stops them. The agent may decide everything else, including starting compressions early. Every tool call goes through the gate in `packages/core/src/agent.ts`; the stop is enforced there, in code, never by a prompt. Never weaken or delete the randomised invariant tests (`machine.test.ts`, `agent-invariant.test.ts`).
- **The pace is a clock.** No model times or generates the count. The tick sound and the pulsing circle are gone from the new screens; a spoken count replaces them.
- **Spoken lines.** The hand-written lines in `lines.ts` stay the preferred wording for fixed moments. For now the reasoning model may word medical answers itself within the rule sheet in the design doc; every such answer is logged.
- **Models.** Coding workers run on Sonnet 5.5; Opus 5.5 only for a second opinion; Codex second opinions run on `gpt-6.1-terra`.
- **Branches.** Work branches start from `origin/agent-coach` and open pull requests into `agent-coach`, not `main`. `main` stays the working backup app and the only thing Railway deploys. `agent-coach` merges to `main` only when the owner says so.
- **Keys.** New key names (OpenAI, Twilio, Vobiz) follow the same rule: names in `.env.example` and the README, values never in the repo, logs, chat, PRs or issues.

Everything else below still applies: claim only what runs, never "clinically reviewed", never press Live mode's Call 108, no Railway CLI, no force pushes, commit identity, TDD, and the three checks before saying done.

## Context you must read first

The owner's handover notes live outside the repo on this server (they are not committed on purpose):

- `~/projects/naadi-handover/01-hackathon-rules.md`: rules, scoring, our own project rules
- `~/projects/naadi-handover/02-idea.md`: the idea and the design choices that must not be undone
- `~/projects/naadi-handover/03-round2-build-and-status.md`: architecture, env vars, known gaps, ranked fix list

Also in the repo: `README.md`, `docs/PLAN.md`, `docs/NETWORK_PLAN.md`, `docs/LANGUAGE_REVIEW.md`, `docs/SOURCES.md`.

## Workflow: one coordinator, many workers (Orca)

- `/home/ubuntu/projects/naadi` is the coordinator checkout. The coordinator plans, dispatches, reviews and merges from here. It stays on `main` and keeps it current with `git pull`.
- One GitHub issue = one branch = one Orca worker in its own worktree. Use the Orca orchestration skill / `orca` CLI to start workers (`orca orchestration worker-start --worktree new-top-level` or the equivalent the skill documents). Orca creates and cleans up worktrees; never create git worktrees by hand and never use Superpowers' using-git-worktrees.
- Before dispatching, run `git fetch`. Each worker brief is self-contained: the issue, the branch name, the base (`origin/main`), what it may edit, the test commands, and the evidence to report back.
- Parallel work: only issues that touch different files run in parallel. Issues that touch `packages/core/src/intents.ts` (fixes 1, 2, 7) run one at a time in that order, each starting from the latest `main`. Same for `packages/core/src/lines.ts` and `packages/core/src/machine.ts`.
- Workers commit locally on their branch, push their branch, and open a PR with `gh pr create` that says `Closes #<issue>`. Workers never push to `main`, never merge, never add the `automerge` label.
- Workers report back with `worker_done` (or the skill's equivalent): what changed, test output, and anything left undone. They ask the coordinator, not the owner, unless a decision is genuinely the owner's.

## Merging (the owner approved automatic merges)

The coordinator merges a PR only when all of these hold:

1. CI is green (`.github/workflows/ci.yml`: tests, typecheck, build, Docker image).
2. Every behaviour change has a test, and the randomised 3,000-session invariant test passes.
3. A review pass with pr-review-toolkit found nothing blocking (and a second opinion via gstack `/codex` for anything in `packages/core`, speech handling or security).
4. The PR claims only what it does.

Then the coordinator adds the `automerge` label; CI squash-merges once checks pass. Railway deploys `main` to the live app automatically.

After every merge to `main`, the coordinator verifies the live app at `https://naadiserver-production.up.railway.app` (wait for the deploy, check `/api/health`, open `/selftest`, and run `/demo` three times with the Playwright skill). If anything regresses, revert the merge commit on `main` immediately (`git revert`, push, label nothing), open an issue with the evidence, and only then investigate.

Merge one PR at a time and verify before the next, so a regression is always traceable to one PR.

## Non-negotiable rules

- **Do not change the idea.** No new emergencies, no new sides, no new product scope. The ranked fix list in handover file 3 is the scope.
- **Safety invariant.** Once compressions start, only a confirmed "breathing" or "ambulance is here" (or a button press) stops the beat. Every change to intents or the state machine keeps the randomised 3,000-session test passing. Never weaken or delete that test.
- **The beat is a clock, not AI.** No model decides anything during CPR. The network can't stop the beat. The operator decides; the copilot only suggests.
- **Every spoken line is written per language** in `packages/core/src/lines.ts`, never machine-translated at run time. New Hindi, Tamil or Telugu lines are marked as not yet reviewed by a native speaker in `docs/LANGUAGE_REVIEW.md`.
- **Claim only what runs.** README, docs and PR text say only what the code does today. Simulated parts stay labelled simulated. Never write "clinically reviewed".
- **Never press Live mode's Call 108** and never test Live mode in a browser: it dials the real 108. Browser testing uses Practice and `/demo` only.
- **Keys stay out of the repo and out of logs.** `.env` is git-ignored; never read, print, copy or commit it. Only `.env.example` is tracked, with names, never values. Never paste keys into chat, PRs, issues or docs.
- **Don't spend ElevenLabs credits needlessly** (about 270k characters left for the month). Don't set `VOICE_WARM`, don't press "Prepare voices", don't regenerate the voice cache. New lines get voiced on first use only.
- **No deploys by hand.** Never run the Railway CLI or change Railway settings. `main` is the only way to the live app.
- **Commit identity:** `Karunasagar <52268863+Karunasagar12@users.noreply.github.com>`, set in this repo's git config. No `Co-Authored-By` lines, no "Generated with" footers in commits or PRs.
- **No force pushes, no history rewrites, no deleting branches other than merged PR branches.**

## Quality

- TDD for logic in `packages/core` and `apps/server`: write the failing test first.
- Before saying done: `npm test`, `npm run typecheck`, `npm run build`. All must pass.
- `apps/web` has no tests yet; issue "web lib tests" adds them. Once they exist, keep them green.
- Verify UI changes in a real browser with the Playwright skill (Practice mode, `/demo`, `/console` with the public PIN).
- Keep a decisions log in `docs/decisions.md` for choices made without the owner.

## Tools: golden path

- Planning and building: Superpowers (writing-plans, executing-plans, test-driven-development, systematic-debugging). Never use superpowers using-git-worktrees.
- Domain logic: mattpocock skills (domain modeling, to-tickets for new issues).
- UI and UX (Best UX award): frontend-design, gstack `/design-review`, `/plan-design-review`; follow the existing design in `docs/designs` and `docs/design-references.md`.
- Review: pr-review-toolkit, plus gstack `/codex` as a second opinion on core, speech and security code. Security: gstack `/cso` on anything touching keys, auth, rate limits or the console PIN.
- Browser testing: Playwright plugin, gstack `/qa` and `/browse`.
- Never run gstack `/ship`, `/land-and-deploy`, `/canary` or anything else that pushes, deploys or bumps versions on its own.

## Commands

```bash
npm ci
npm test            # core + server
npm run typecheck
npm run build
npm run dev:server  # API on :8080
npm run dev:web     # app on :5173, proxies /api
docker compose up   # whole app on :8080, works with no keys
```
