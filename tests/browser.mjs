// Opens a page from this repo in headless Chrome and lets a script talk to it.
// Used by run-audio-checks.mjs and render-clips.mjs (Node 22+, for the built-in WebSocket).
// Set CHROME=/path/to/browser to choose the browser.
//
// It serves the repo itself on a free port and starts the browser with a fresh profile
// (so it never runs stale cached code).
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.mp3': 'audio/mpeg' };

const BROWSERS = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function fail(message) {
  console.error(message);
  process.exit(1);
}

// Opens `page` (a path in the repo, with an optional query). Returns the browser's
// name, `evaluate(expression)` to run code in the page and get its value back, and
// `close()`.
export async function openPage(page) {
  if (typeof WebSocket === 'undefined') fail('Needs Node 22 or newer (for the built-in WebSocket).');
  const browserPath = BROWSERS.find(p => existsSync(p));
  if (!browserPath) fail('No Chrome, Chromium or Edge found. Set CHROME=/path/to/browser.');

  // A tiny static server for the repo, read-only, no directory listings.
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^[/\\]+/, '');
    if (path.startsWith('..')) return res.writeHead(403).end();
    try {
      const body = await readFile(join(ROOT, path));
      res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const pageUrl = `http://127.0.0.1:${server.address().port}/${page}`;

  const profile = await mkdtemp(join(tmpdir(), 'ambient-lull-'));
  const browser = spawn(browserPath, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  let ws;
  async function close() {
    ws?.close();
    browser.kill();
    server.close();
    await sleep(300);
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }

  try {
    // The browser prints its debugging address on stderr once it's ready.
    let startTimer;
    const wsUrl = await new Promise((resolve, reject) => {
      let log = '';
      browser.stderr.on('data', chunk => {
        log += chunk;
        const match = log.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) resolve(match[1]);
      });
      browser.on('exit', () => reject(new Error(`The browser exited early:\n${log}`)));
      startTimer = setTimeout(() => reject(new Error('The browser did not start in time.')), 20000);
    }).finally(() => clearTimeout(startTimer)); // a live timer would keep a finished run open for 20 s

    // Connect to the browser, open a tab, and talk to it.
    let id = 0;
    const pending = new Map();
    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('Could not connect to the browser.')); // the event itself has no message
    });
    ws.onmessage = e => {
      const msg = JSON.parse(e.data);
      pending.get(msg.id)?.resolve(msg);
      pending.delete(msg.id);
    };
    ws.onclose = () => {
      for (const { reject } of pending.values()) reject(new Error('Lost the connection to the browser.'));
      pending.clear();
    };
    // Sends one command. With `timeoutMs`, a command the browser never answers fails instead of
    // waiting forever (issue #20: a stuck page load hung every run with no output). Evaluate has no
    // limit unless one is passed, since rendering a long clip legitimately takes minutes.
    const send = (method, params = {}, sessionId, timeoutMs) => new Promise((resolve, reject) => {
      // A closed socket drops messages silently, so a command sent after the close would wait forever.
      if (ws.readyState !== WebSocket.OPEN) return reject(new Error('Lost the connection to the browser.'));
      const myId = ++id;
      const timer = timeoutMs && setTimeout(() => {
        pending.delete(myId);
        reject(new Error(`The browser didn't answer ${method} within ${timeoutMs / 1000} s.`));
      }, timeoutMs);
      pending.set(myId, {
        // An error reply has no `result`, so say what the browser refused instead of failing later.
        resolve: msg => {
          clearTimeout(timer);
          if (msg.error) reject(new Error(`The browser refused ${method}: ${msg.error.message}`));
          else resolve(msg);
        },
        reject: err => { clearTimeout(timer); reject(err); },
      });
      ws.send(JSON.stringify({ id: myId, method, params, sessionId }));
    });
    const SETUP_MS = 30000;
    const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' }, undefined, SETUP_MS);
    const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true }, undefined, SETUP_MS);
    const evaluate = async (expression, timeoutMs) =>
      (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId, timeoutMs)).result?.result?.value;
    const { result: { errorText } = {} } = await send('Page.navigate', { url: pageUrl }, sessionId, SETUP_MS);
    if (errorText) throw new Error(`The browser couldn't load ${pageUrl}: ${errorText}`);
    return { browserName: browserPath.split('/').pop(), evaluate, close };
  } catch (err) {
    await close();
    throw err;
  }
}

// Waits until `expression` gives a truthy value in the page, checking every second.
// Each check gets 30 s, so a page that stops answering fails the run instead of hanging it.
const POLL_MS = 30000;
export async function waitFor(evaluate, expression, timeoutMs, what) {
  const started = Date.now();
  let value;
  while (!(value = await evaluate(expression, POLL_MS))) {
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}.`);
    await sleep(1000);
  }
  return value;
}
