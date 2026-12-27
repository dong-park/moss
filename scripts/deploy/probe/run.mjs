import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { probeHttp } from './http.mjs';
import { probeSync } from './sync.mjs';

const DEFAULT_INTERVAL_MS = 200;
const DEFAULT_DURATION_MS = 20000;
const DEFAULT_WRITE_INTERVAL_MS = 500;
const DEFAULT_MAX_HTTP_FAILURES = 0;
const DEFAULT_MAX_SYNC_GAP_MS = 10000;
const DEFAULT_MAX_MISSING = 0;

function numberArg(name, value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error(`${name} must be a non-negative integer`);
  return parsed;
}

export function parseArgs(argv, env = process.env) {
  const options = {
    http: [],
    sync: null,
    board: null,
    httpToken: env.PROBE_HTTP_TOKEN || null,
    syncToken: env.PROBE_SYNC_TOKEN || null,
    intervalMs: DEFAULT_INTERVAL_MS,
    durationMs: DEFAULT_DURATION_MS,
    writeIntervalMs: DEFAULT_WRITE_INTERVAL_MS,
    maxHttpFailures: DEFAULT_MAX_HTTP_FAILURES,
    maxSyncGapMs: DEFAULT_MAX_SYNC_GAP_MS,
    maxMissing: DEFAULT_MAX_MISSING,
  };
  const valueOf = (flag, index) => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} requires a value`);
    return value;
  };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    switch (flag) {
      case '--http':
        options.http.push(valueOf(flag, index++));
        break;
      case '--sync':
        options.sync = valueOf(flag, index++);
        break;
      case '--board':
        options.board = valueOf(flag, index++);
        break;
      case '--interval-ms':
        options.intervalMs = numberArg(flag, valueOf(flag, index++));
        break;
      case '--duration-ms':
        options.durationMs = numberArg(flag, valueOf(flag, index++));
        break;
      case '--write-interval-ms':
        options.writeIntervalMs = numberArg(flag, valueOf(flag, index++));
        break;
      case '--max-http-failures':
        options.maxHttpFailures = numberArg(flag, valueOf(flag, index++));
        break;
      case '--max-sync-gap-ms':
        options.maxSyncGapMs = numberArg(flag, valueOf(flag, index++));
        break;
      case '--max-missing':
        options.maxMissing = numberArg(flag, valueOf(flag, index++));
        break;
      default:
        throw new Error(`unknown argument: ${flag}`);
    }
  }
  if (options.http.length === 0 && options.sync === null) throw new Error('at least one --http or --sync is required');
  if (options.sync !== null) {
    if (!options.board) throw new Error('--board is required with --sync');
    if (!options.syncToken) throw new Error('PROBE_SYNC_TOKEN is required with --sync');
  }
  return options;
}

export async function runProbe(options) {
  const startedAt = Date.now();
  const httpPromise = options.http.length > 0
    ? probeHttp({ urls: options.http, intervalMs: options.intervalMs, durationMs: options.durationMs, token: options.httpToken })
    : Promise.resolve({});
  const syncPromise = options.sync !== null
    ? probeSync({
        url: options.sync,
        board: options.board,
        token: options.syncToken,
        durationMs: options.durationMs,
        writeIntervalMs: options.writeIntervalMs,
      })
    : Promise.resolve(null);
  const [http, sync] = await Promise.all([httpPromise, syncPromise]);
  const failures = [];
  for (const [url, stats] of Object.entries(http)) {
    if (stats.failures > options.maxHttpFailures) failures.push(`http ${url}: failures ${stats.failures} > ${options.maxHttpFailures}`);
  }
  if (sync !== null) {
    for (const gap of sync.gaps_ms) {
      if (gap > options.maxSyncGapMs) failures.push(`sync gap ${gap}ms > ${options.maxSyncGapMs}ms`);
    }
    if (sync.missing > options.maxMissing) failures.push(`sync missing ${sync.missing} > ${options.maxMissing}`);
  }
  return {
    ok: failures.length === 0,
    started_at: new Date(startedAt).toISOString(),
    duration_ms: Date.now() - startedAt,
    http,
    sync,
    thresholds: {
      max_http_failures: options.maxHttpFailures,
      max_sync_gap_ms: options.maxSyncGapMs,
      max_missing: options.maxMissing,
    },
    failures,
  };
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2), process.env);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
    return;
  }
  try {
    const result = await runProbe(options);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: error.message })}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
