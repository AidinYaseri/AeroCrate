# Aero Crate review loop

Started 2026-11-10. Scope: existing app functionality, rendered UI, and regression QA.

## Agents

- `verify_function_ui`: exercises the rendered app and reports reproducible functionality/UI issues.
- `implementation`: owns source and regression-test changes for confirmed findings.
- `qa`: independently checks correctness, persistence, edge cases, tests, type checking, and builds.
- Coordinator: routes findings and repeats review after changes.

Completion requires both reviewers to report no remaining actionable findings on the final source. This is scoped review signoff, not a claim that all possible defects have been eliminated.

## Isolation and rollback

- Source baseline: `source-before-review.zip` (created before changes; this workspace has no Git repository).
- UI test server: `http://127.0.0.1:4981`, using fictional data in `.qa/ui-verifier.db`.
- Real library, credentials, and external DJ libraries are outside the test data scope.
- Implementation detail and checks are recorded in `implementation-log.md`.

## Status: incomplete — agent usage limit

All three agents stopped with a usage-limit error before independent final review. The service said to retry at 1:24 PM; the client timezone is America/Toronto. Neither reviewer has issued PASS. Rendered UI inspection was not completed: the initial browser could not reach the sandboxed local server, and the agent stopped after an unrestricted server launch was approved.

Five confirmed defects were fixed:

1. Discover split search text on the letter `s` instead of whitespace.
2. Track editing could replace a saved remix override during unrelated edits.
3. Stored embedded-artwork URLs, including their cache query, blocked editor submission.
4. Manually adding an existing track with new metadata could persist the merge but leave the HTTP request hanging.
5. Set Builder row actions used visible row positions as original slot positions after a library track was removed, affecting the wrong track. Original slot positions now stay separate; replacement dialogs use the remaining visible order.

The coordinator completed fixes 4–5 after the agents stopped. They have automated regression coverage but still need independent review and rendered workflow checks.

## Final checks on saved source

- `npm run typecheck`: PASS.
- `npm test -- --maxWorkers=1`: PASS, 118 tests across 10 files. Approved unrestricted execution was needed for local HTTP tests; sandbox execution failed with loopback EACCES. A previous parallel run had a synthetic audio test timeout; the complete single-worker run passed without changing the test timeout.
- `npm run build`: PASS after approved unrestricted execution; sandbox Vite worker realpath failed with EPERM.
- `node scripts/build-electron.mjs`: PASS.
- Updated source, browser build, and Electron bundles. No installer was rebuilt or installed.
- No real library data was changed.

## Resume checklist

1. Resume `verify_function_ui` and `qa` for independent review of the current source, using `implementation` for further fixes.
2. Exercise Home, Library import/edit/delete, Play Next, Set Builder, Discover, and dialogs in the rendered app at supported desktop sizes.
3. Recheck all five fixed cases. Import embedded art through the real Store/API so its URL includes `?v=`. Check lock/replace/remove/play-length/overlap actions after deleting an earlier track from the library.
4. Investigate two unconfirmed candidates noted during source review: Discover stale external-search responses when queries change; Tonight history behavior after New gig and screen remount. They are not yet validated defects.
5. Repeat fixes and review until both independent reviewers explicitly report no actionable findings on the same final source. Do not treat the current passing automated suite as UI signoff.

The temporary `.qa/qa-repro.mts` captures the old failures and is diagnostic, not an automated regression test; the maintained regressions are in `tests/review-fixes.test.ts`.
