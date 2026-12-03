# Root Cause Analysis: GitHub Issue #20

## Issue Summary

- **GitHub Issue ID**: #20
- **Issue URL**: https://github.com/joseph-fajen/ambient-lull/issues/20
- **Title**: Forest clip render stalls in headless Chrome with no output
- **Reporter**: joseph-fajen
- **Status**: Open

## Assessment

| Metric | Value | Reasoning |
|--------|-------|-----------|
| Severity | High | Every headless run (`npm run clips`, `npm run clips:forest`, and by the same code path `npm run test:audio`) hangs forever, with no error. The audio checks are the project's measurement gate. A workaround exists (a `CHROME=` wrapper, below). |
| Complexity | Low | One file, `tests/browser.mjs`: one Chrome flag, plus timeouts and error checks on the messages to Chrome. |
| Confidence | Medium | The failing step, the workaround and the missing timeouts are each shown by a run. Why Chrome's sandboxed network process stopped working on this Mac is not known (see "Not yet known"). |

## Problem Description

**Expected Behavior:** a clip render opens the test page in headless Chrome, renders and writes the clips, and exits.

**Actual Behavior:** the run prints nothing and never ends. Headless Chrome stays open and nearly idle.

**Symptoms:**
- `npm run clips:forest` (branch `forest-spike`) ran over 10 minutes with no output and no file (2026-12-02).
- `node tests/render-clips.mjs --sounds kalimba --seconds 5` on `main` also hangs: stopped by a 90 s limit, with nothing written. The page's own 30 s "not ready" timeout never fired.
- A headless Chrome was left running after the run was stopped.

## Reproduction

**Steps to Reproduce:**
1. On this Mac, on `main`: `node tests/render-clips.mjs --sounds kalimba --seconds 5`
2. Observe: no output, no clip, no exit.
3. Without any project code: `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --user-data-dir=$(mktemp -d) --dump-dom https://example.com/` also hangs (stopped at 25 s, nothing printed).

**Reproduction Verified:** Yes.

## Root Cause

### Affected Components

- **Files**: `tests/browser.mjs` (shared by `tests/render-clips.mjs`, `tests/run-audio-checks.mjs` and, on `forest-spike`, `tests/render-forest-clips.mjs`)
- **Functions**: `openPage` (the Chrome arguments, `send`, `Page.navigate`), `waitFor`
- **Dependencies**: Google Chrome 158.0.8127.91 on macOS 27.0.1. The fault is the same in every Chromium tried (140, 145, 158).

### Analysis

Two causes stack up. The trigger is outside the code: on this Mac, headless Chromium's network process, which Chrome runs as a separate sandboxed process, never answers. No network page loads, local or public, while built-in pages (`data:` URLs) load at once. The reason it is silent and endless is in the code: `tests/browser.mjs` waits for Chrome's replies with no time limit and ignores navigation errors, so a stuck load becomes a hang instead of an error.

**Evidence Chain (5 Whys):**
```
WHY does the render print nothing and never end?
  → because the first Runtime.evaluate never returns, so waitFor never reaches its own timeout check
    (evidence: tests/browser.mjs:115 — `while (!(value = await evaluate(expression)))`; the timeout is only checked after an evaluate returns)
WHY does evaluate never return?
  → because Page.navigate never got a reply, and the page target stays busy with the stuck navigation
    (evidence: a diagnostic run, logging every message to Chrome with a 15 s limit: createTarget and attachToTarget reply in under 0.1 s;
     Page.navigate gets no reply in 15 s; every evaluate after it gets none either)
WHY does Page.navigate never reply?
  → because Chrome never sends the request: the local server logs no request at all,
    and a public page (https://example.com) hangs the same way, while a data: URL loads in under 0.1 s
WHY does no network request go out?
  → because Chrome's sandboxed network process doesn't work in headless mode on this Mac:
    with --no-sandbox, or with the network service kept in the main process (--enable-features=NetworkServiceInProcess2),
    the same --dump-dom load finishes in 1–2 s and returns the page (2,375 bytes)
WHY does the project hang instead of failing with a message?
  ROOT CAUSE (code): send() has no timeout and never rejects, and Page.navigate's reply isn't checked
    (evidence: tests/browser.mjs:95-98 — `new Promise(resolve => { pending.set(++id, resolve); ws.send(...) })`;
     tests/browser.mjs:103 — `await send('Page.navigate', { url: pageUrl }, sessionId);` with the result unused)
```

**Ruled out (each tested):**
- A Chrome update: Chrome for Testing 158.0.8127.18, Chrome for Testing 145 and Chromium 140 all hang the same way.
- The pending relaunch of the everyday Chrome (still 155 in memory since 2026-10-17): a separate Chrome for Testing hangs too.
- A macOS update: macOS 27.0.1 was installed 2026-10-14, before the working render on 2026-11-12.
- A proxy, VPN or network filter: no proxy set (`scutil --proxy`); `--no-proxy-server` still hangs; no VPN or content-filter extension installed.
- Chrome's Local Network Access check: `--disable-features=LocalNetworkAccessChecks` still hangs.
- 4 orphaned headless network processes from another tool (started 06:50 on 2026-12-02): ended with the owner's OK; still hangs.

**Not yet known:** why the sandboxed network process fails. The Mac has been up since 2026-10-17. A restart is the cheapest untested check.

**After a restart, check (before any code change):**
```bash
D=$(mktemp -d); timeout 25 "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --user-data-dir=$D --dump-dom https://example.com/ | wc -c; rm -rf $D
node tests/render-clips.mjs --sounds kalimba --seconds 5
```
- The first prints about 2375 and the second writes a clip: the restart cleared the trigger. The fix is still worth making for the time limits (the silent hang), and the flag becomes optional.
- The first prints 0 after 25 s: the restart didn't help, so the fix goes ahead as written.

**Code Location:**
```
tests/browser.mjs:58-61   spawn(browserPath, ['--headless=new', '--remote-debugging-port=0', ..., 'about:blank'])   # no network-service flag
tests/browser.mjs:95-98   const send = (...) => new Promise(resolve => { ... })   # no timeout, never rejects, no onclose
tests/browser.mjs:103     await send('Page.navigate', { url: pageUrl }, sessionId);   # errorText ignored
tests/browser.mjs:82      setTimeout(() => reject(...), 20000);   # never cleared: keeps a finished run alive up to 20 s
```

### Related Issues

- `CLAUDE.md` already runs Chromium with `--no-sandbox` in cloud sessions (as root it won't start otherwise), through a `CHROME=` wrapper. This is a different trigger with a similar fix.
- `forest-spike` has its own copy of `tests/browser.mjs` (branched from `main`), so the fix needs merging into that branch too, or the spike can use the `CHROME=` wrapper.

## Impact Assessment

**Scope:** every headless Chrome run on the owner's Mac. Cloud sessions are not shown to be affected.

**Affected Features:**
- `npm run clips` (verified hanging)
- `npm run clips:forest` (verified hanging)
- `npm run test:audio` (same `openPage` and `Page.navigate` path; inferred, not run)
- The planned tuning-page workflow's quick peak check

**Severity Justification:** High, because the measurement gate and all listening clips are blocked, and the failure is a silent endless hang, which cost over 10 minutes before anyone noticed. A workaround exists, so it is not Critical.

**Data/Security Concerns:** none. Test tooling only, and the pages are the project's own. The chosen fix keeps Chrome's sandbox for page renderers.

## Proposed Fix

### Fix Strategy

Make the runs work, and make any future stall fail fast with a clear message.

### Files to Modify

1. **tests/browser.mjs**
   - Changes:
     - Add `--enable-features=NetworkServiceInProcess2` to the Chrome arguments, with a one-line comment saying why.
     - Give `send` a time limit for the setup calls (`Target.createTarget`, `Target.attachToTarget`, `Page.navigate`), for example 30 s, that rejects with "Chrome didn't answer <method>".
     - Reject every pending call if the websocket closes.
     - Fail if `Page.navigate` returns an `errorText`.
     - Clear the 20 s start timer once Chrome is listening.
   - Reason: the flag fixes this Mac (verified with the real renderer). The time limits turn the next stall, whatever causes it, into a clear error within seconds.

`Runtime.evaluate` keeps no time limit by default: a 4-minute clip render is legitimately long. The callers' `waitFor` limits then work, because navigation can no longer hang.

### Alternative Approaches

- **`--no-sandbox`**: also verified, and simplest, but it drops the sandbox for every Chrome process. The narrower flag keeps the renderer sandbox. (Cloud sessions keep their own `--no-sandbox` wrapper.)
- **Use the `CHROME=` wrapper only, with no code change**: works today (verified), but every session would need to know about it, and the silent hang would remain.
- **Restart the Mac and change nothing**: untested. It might clear the trigger, but the code would still hang silently the next time anything stalls.

### Risks and Considerations

- `NetworkServiceInProcess2` is an internal Chrome feature name and could be removed in a future version. The new time limit would then turn that into a clear error, not a hang. `--no-sandbox` is the fallback.
- Running the network service inside the main browser process is less isolated. That's acceptable for loading the project's own local pages.

### Testing Requirements

**Test Cases Needed:**
1. A short clip render finishes and exits promptly (no 20 s tail).
2. The full audio checks still pass (shared helper).
3. A stall fails fast: run with `CHROME` pointing at a wrapper without the flag (so the hang returns), and check that it now stops within about 30 s with "Chrome didn't answer Page.navigate".

**Validation Commands:**
```bash
npm test
node tests/render-clips.mjs --sounds kalimba --seconds 5      # finishes in seconds and writes clips/01 Kalimba (thumb piano).mp3
npm run test:audio                                             # about 5-7 minutes; must pass
```

## Implementation Plan

1. Branch from `main`.
2. Make the `tests/browser.mjs` changes above.
3. Run the validation commands and test case 3.
4. Commit, then open the PR (`piv-create-pr`) and review it (`piv-review-pr`).
5. Later, bring the fix into `forest-spike` so `npm run clips:forest` works there.

This RCA document should be used by the `piv-implement-issue` skill.

## Next Steps

1. Review this RCA document
2. Run the `piv-implement-issue` skill with issue #20 to implement the fix
3. Run the `piv-commit` skill after implementation complete
