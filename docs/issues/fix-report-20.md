# Fix report: GitHub issue #20

**Issue**: Forest clip render stalls in headless Chrome with no output
**Issue URL**: https://github.com/joseph-fajen/ambient-lull/issues/20

**Root cause** (from `docs/issues/issue-20.md`): on the owner's Mac, headless Chromium's sandboxed network process stopped answering, so no page loaded. `tests/browser.mjs` waited on the browser with no time limit and ignored load errors, so every run hung silently.

**After the restart (2026-12-02):** restarting the Mac cleared the trigger. Plain headless Chrome loaded https://example.com in 2 s, and the clip renderer worked with no flag. The owner chose the smaller fix: no Chrome flag, only the changes that turn the next stall into a clear error.

## Changes made

**`tests/browser.mjs`** (1 file, 29 lines added, 9 removed)
- Lines 74, 83-84: the 20 s start-up timer is cleared once the browser is listening. A live timer kept every finished run open for up to 20 s.
- Lines 93-116: `send` takes an optional time limit and rejects with "The browser didn't answer <method> within <n> s." Every waiting call is rejected if the connection to the browser closes, and a call made after it closed fails at once.
- Lines 118-119: `Target.createTarget` and `Target.attachToTarget` have a 30 s limit.
- Lines 122-123: `Page.navigate` has a 30 s limit, and its `errorText` now fails the run with the URL and the error.
- `Runtime.evaluate` has no limit by default: a 4-minute clip render legitimately takes minutes.
- After the PR review: an error reply from the browser now fails with what it refused, and a failed connection says so, instead of "[object Event]".
- `waitFor` gives each quick check 30 s (added after the PR review). Before, a page that froze after loading still hung the run, because `waitFor` checked its own limit only after each check came back.

## Tests

No unit test was added. `tests/browser.mjs` drives a real browser, and the project's unit tests cover only the pure modules (`node --test`, no browser). The fix was verified by runs instead. Each one fakes a broken network by pointing Chrome's proxy at a local port, with `--proxy-bypass-list="<-loopback>"` so local pages go through it too.

| Check | Before the fix | After |
|---|---|---|
| `node tests/render-clips.mjs --sounds kalimba --seconds 5` | works, exits after 21 s | works, exits after 3 s |
| Load refused (proxy to a closed port) | not tried | fails after 1 s: "The browser couldn't load http://127.0.0.1:…/tests/clips.html?…: net::ERR_PROXY_CONNECTION_FAILED" |
| Load never answered (proxy to a port that accepts and stays silent; the issue #20 case) | hung forever | fails after 31 s: "The browser didn't answer Page.navigate within 30 s." |
| Connection to the browser drops mid-run (`run-audio-checks.mjs`, browser ended after 15 s) | hung forever | fails after 16 s: "Lost the connection to the browser." |
| Page freezes after loading (a throwaway page that loops forever 1.5 s after load) | hung forever | fails after 33 s: "The browser didn't answer Runtime.evaluate within 30 s." |
| The browser sends an error reply (`evaluate(123)`, not a string) | unclear "Cannot destructure…", or carried on | fails at once: "The browser refused Runtime.evaluate: Invalid parameters" |
| The connection to the browser can't open (a closed port, same handler) | "[object Event]" | "Could not connect to the browser." |
| Leftover headless Chrome after each run | yes (when stopped by hand) | none |

## Validation results

- `npm test`: 104 passed, 0 failed.
- `npm run test:audio`: the page reported "All 17 checks passed." But the runner never printed it: its connection to the browser dropped partway through (possibly during an internet interruption; not confirmed), and its next check-ins were silently dropped and waited forever. Stopped by hand after 18 minutes. The 30 min limit couldn't have ended it, because `waitFor` checks it only after each check-in comes back. This found the gap fixed by the last change below. Not re-run in full since (no change to `src/audio.js` or `src/samples.js`; the page itself passed with this helper).

## Deviations from the RCA

- **No `--enable-features=NetworkServiceInProcess2` flag.** The owner's call after the restart cleared the trigger. The flag depends on an internal Chrome feature name, and the time limits now make any recurrence visible within 30 s. The RCA lists the flag as the verified workaround if it comes back.
- **No unit test** (see Tests above).
- **A call made after the connection closed fails at once** (2 lines in `send`, the owner's OK). The RCA covered calls waiting at the moment of the close, but not calls made afterwards, which a closed WebSocket drops without an error. Found by the audio-check run above.
- **The fix is on `main`'s helper only.** `forest-spike` has its own copy of `tests/browser.mjs`; bring the fix in when that branch is used again.

## Ready for commit

Suggested message:
```
fix(tests): fail fast when headless Chrome stops answering (#20)
```
