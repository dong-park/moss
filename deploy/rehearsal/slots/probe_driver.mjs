// Runs scripts/deploy/probe's HTTP and sync probes against a real proxy until EOF/STOP.
// probeHttp/probeSync have a fixed duration; Date.now/setTimeout are shifted at stop so
// the probes finish their own summaries immediately instead of waiting out a long window.
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const [probeDir, configPath, outPath] = process.argv.slice(2);
const config = JSON.parse(await readFile(configPath, 'utf8'));
const { probeHttp } = await import(pathToFileURL(join(probeDir, 'http.mjs')).href);
const { probeSync } = await import(pathToFileURL(join(probeDir, 'sync.mjs')).href);

const realNow = Date.now;
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realClearTimeout = globalThis.clearTimeout.bind(globalThis);
const realSetInterval = globalThis.setInterval.bind(globalThis);
const realClearInterval = globalThis.clearInterval.bind(globalThis);
const LONG_MS = 1e9;
let skew = 0;
Date.now = () => realNow() + skew;
const durationTimers = [];
const probeIntervals = new Set();
let recording = false;
globalThis.setTimeout = (fn, ms, ...args) => {
  if (ms >= 1e8) {
    const entry = { fn, args, id: null };
    entry.id = realSetTimeout(() => {
      const index = durationTimers.indexOf(entry);
      if (index >= 0) durationTimers.splice(index, 1);
    }, 2147483000);
    durationTimers.push(entry);
    return entry.id;
  }
  return realSetTimeout(fn, ms, ...args);
};
globalThis.setInterval = (fn, ms, ...args) => {
  const id = realSetInterval(fn, ms, ...args);
  if (recording) probeIntervals.add(id);
  return id;
};

recording = true;
const httpPromise = probeHttp({
  urls: config.urls,
  intervalMs: config.intervalMs ?? 200,
  token: config.token ?? undefined,
  durationMs: LONG_MS,
}).then(value => ({ ok: true, value }), error => ({ ok: false, error: String(error?.message ?? error) }));
const syncPromise = probeSync({
  url: config.syncUrl,
  board: config.board,
  token: config.syncToken,
  durationMs: LONG_MS,
  writeIntervalMs: config.writeIntervalMs ?? 500,
}).then(value => ({ ok: true, value }), error => ({ ok: false, error: String(error?.message ?? error) }));

let finishing = null;
function finish() {
  if (finishing) return finishing;
  finishing = (async () => {
    recording = false;
    skew = 1e12;
    for (const id of probeIntervals) realClearInterval(id);
    probeIntervals.clear();
    const timers = durationTimers.splice(0);
    for (const timer of timers) {
      realClearTimeout(timer.id);
      try { timer.fn(...timer.args); } catch {}
    }
    skew = 0;
    const [http, sync] = await Promise.all([httpPromise, syncPromise]);
    const result = {
      http: http.ok ? http.value : {},
      http_error: http.ok ? null : http.error,
      sync: sync.ok ? sync.value : null,
      sync_error: sync.ok ? null : sync.error,
    };
    await writeFile(outPath, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  })();
  return finishing;
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (line.trim() === 'STOP') finish().then(() => process.exit(0), () => process.exit(1));
});
rl.on('close', () => finish().then(() => process.exit(0), () => process.exit(1)));
