import http from 'node:http';
import https from 'node:https';

const DEFAULT_INTERVAL_MS = 200;
const DEFAULT_DURATION_MS = 20000;
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
const FAILED_LIMIT = 50;

function createAgents(url) {
  const lib = url.protocol === 'https:' ? https : http;
  return {
    fresh: new lib.Agent({ keepAlive: false }),
    reused: new lib.Agent({ keepAlive: true }),
  };
}

function send(url, mode, agent, { token, timeoutMs, onResult }) {
  const lib = url.protocol === 'https:' ? https : http;
  const headers = mode === 'fresh' ? { connection: 'close' } : {};
  if (token) headers.authorization = `Bearer ${token}`;
  let settled = false;
  const request = lib.request(url, { method: 'GET', agent, headers }, response => {
    response.resume();
    response.on('end', () => settle(response.complete && response.statusCode < 500, `status ${response.statusCode}`));
    response.on('close', () => settle(false, `closed after status ${response.statusCode}`));
  });
  const timer = setTimeout(() => {
    settle(false, `no response in ${timeoutMs}ms`);
    request.destroy();
  }, timeoutMs);
  function settle(ok, reason) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    onResult(ok, reason);
  }
  request.on('error', error => settle(false, error.code ?? error.message));
  request.end();
}

function summarize(attempts, endAt, intervalMs) {
  const sorted = [...attempts].sort((a, b) => a.startedAt - b.startedAt);
  let runStart = null;
  let lastFailureStart = null;
  let longest = 0;
  for (const attempt of sorted) {
    if (!attempt.ok) {
      if (runStart === null) runStart = attempt.startedAt;
      lastFailureStart = attempt.startedAt;
      continue;
    }
    if (runStart !== null) {
      longest = Math.max(longest, attempt.startedAt - runStart);
      runStart = null;
    }
  }
  if (runStart !== null) longest = Math.max(longest, Math.min(endAt, lastFailureStart + intervalMs) - runStart);
  return { requests: sorted.length, failures: sorted.filter(attempt => !attempt.ok).length, longest_failure_ms: longest };
}

export async function probeHttp({
  urls,
  intervalMs = DEFAULT_INTERVAL_MS,
  durationMs = DEFAULT_DURATION_MS,
  token,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
}) {
  if (!Array.isArray(urls) || urls.length === 0) throw new Error('at least one http url is required');
  const targets = urls.map(value => {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`unsupported http url: ${value}`);
    return { value, url, agents: createAgents(url), pending: new Set(), attempts: [] };
  });
  const startAt = Date.now();
  const endAt = startAt + durationMs;
  const run = (target, mode) => {
    const attempt = { startedAt: Date.now(), ok: false, mode };
    target.attempts.push(attempt);
    target.modeAttempts ??= {};
    target.modeAttempts[mode] ??= [];
    target.modeAttempts[mode].push(attempt);
    let settle;
    const promise = new Promise(resolve => { settle = resolve; });
    target.pending.add(promise);
    send(target.url, mode, target.agents[mode], {
      token,
      timeoutMs: requestTimeoutMs,
      onResult(ok, reason) {
        attempt.ok = ok;
        attempt.reason = reason;
        target.pending.delete(promise);
        settle();
      },
    });
  };
  const tick = () => {
    if (Date.now() >= endAt) return;
    for (const target of targets) {
      run(target, 'fresh');
      run(target, 'reused');
    }
  };
  tick();
  const timer = setInterval(() => {
    if (Date.now() < endAt) tick();
  }, intervalMs);
  await new Promise(resolve => setTimeout(resolve, Math.max(0, endAt - Date.now())));
  clearInterval(timer);
  await Promise.all([...targets.flatMap(target => [...target.pending])]);
  const finishedAt = Date.now();
  const result = {};
  for (const target of targets) {
    const { requests, failures, longest_failure_ms } = summarize(target.attempts, Math.min(endAt, finishedAt), intervalMs);
    const breakdown = mode => summarize(target.modeAttempts?.[mode] ?? [], Math.min(endAt, finishedAt), intervalMs);
    const fresh = breakdown('fresh');
    const reused = breakdown('reused');
    result[target.value] = {
      requests,
      failures,
      longest_failure_ms,
      fresh: { requests: fresh.requests, failures: fresh.failures },
      reused: { requests: reused.requests, failures: reused.failures },
      failed: target.attempts.filter(attempt => !attempt.ok).slice(0, FAILED_LIMIT)
        .map(({ startedAt, mode, reason }) => ({ at: startedAt, mode, reason })),
    };
    target.agents.fresh.destroy();
    target.agents.reused.destroy();
  }
  return result;
}
