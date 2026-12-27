import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './run.mjs';

const fixturePath = fileURLToPath(new URL('./fixtures/hocuspocus-server.mjs', import.meta.url));
const probePath = fileURLToPath(new URL('./run.mjs', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function startServer(port, extraArgs = []) {
  const child = spawn(process.execPath, [fixturePath, String(port), ...extraArgs], { stdio: ['ignore', 'pipe', 'inherit'] });
  const ready = new Promise((resolve, reject) => {
    let output = '';
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes(`LISTENING ${port}`)) resolve();
    });
    child.once('exit', code => reject(new Error(`hocuspocus fixture exited ${code}`)));
  });
  return { child, ready };
}

function runCli(args, env = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [probePath, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PROBE_SYNC_TOKEN: 'probe-secret-token', ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('exit', code => resolve({ code, stdout, stderr }));
  });
}

test('parseArgs keeps the documented defaults and accepts threshold overrides', () => {
  const defaults = parseArgs(['--http', 'http://127.0.0.1:8080/health'], {});
  assert.equal(defaults.intervalMs, 200);
  assert.equal(defaults.writeIntervalMs, 500);
  assert.equal(defaults.maxHttpFailures, 0);
  assert.equal(defaults.maxSyncGapMs, 10000);
  assert.equal(defaults.maxMissing, 0);
  const overrides = parseArgs([
    '--http', 'http://127.0.0.1:8080/health',
    '--sync', 'ws://127.0.0.1:1234',
    '--board', 'b',
    '--max-http-failures', '2',
    '--max-sync-gap-ms', '3000',
    '--max-missing', '1',
  ], { PROBE_SYNC_TOKEN: 'token' });
  assert.equal(overrides.maxHttpFailures, 2);
  assert.equal(overrides.maxSyncGapMs, 3000);
  assert.equal(overrides.maxMissing, 1);
  assert.throws(() => parseArgs(['--sync', 'ws://127.0.0.1:1234', '--board', 'b'], {}), /PROBE_SYNC_TOKEN/);
});

test('real Hocuspocus restart is captured as a sync gap and the run passes', async t => {
  const port = await freePort();
  let server = startServer(port);
  await server.ready;
  t.after(() => server.child.kill('SIGKILL'));
  const cli = runCli([
    '--sync', `ws://127.0.0.1:${port}`,
    '--board', 'probe-board',
    '--duration-ms', '6000',
  ]);
  await sleep(2000);
  server.child.kill('SIGKILL');
  await sleep(1500);
  server = startServer(port);
  await server.ready;
  const { code, stdout, stderr } = await cli;
  assert.equal(stderr, '');
  assert.equal(stdout.trim().split('\n').length, 1);
  const result = JSON.parse(stdout.trim());
  assert.equal(code, 0, JSON.stringify(result));
  assert.equal(result.ok, true);
  assert.ok(result.sync.gaps_ms.length >= 1, JSON.stringify(result.sync));
  const longest = Math.max(...result.sync.gaps_ms);
  assert.ok(longest >= 500, `gap ${longest}ms`);
  assert.ok(longest < 10000, `gap ${longest}ms`);
  assert.equal(result.sync.missing, 0);
  assert.ok(!stdout.includes('probe-secret-token'));
});

test('a deliberately dropped write shows up as missing and exits 1', async t => {
  const port = await freePort();
  const server = startServer(port, ['--drop-at', '5']);
  await server.ready;
  t.after(() => server.child.kill('SIGKILL'));
  const { code, stdout, stderr } = await runCli([
    '--sync', `ws://127.0.0.1:${port}`,
    '--board', 'probe-board',
    '--duration-ms', '3000',
    '--write-interval-ms', '200',
  ]);
  assert.equal(stderr, '');
  assert.equal(stdout.trim().split('\n').length, 1);
  const result = JSON.parse(stdout.trim());
  assert.equal(code, 1, JSON.stringify(result));
  assert.equal(result.ok, false);
  assert.ok(result.sync.missing >= 1, JSON.stringify(result.sync));
  assert.ok(result.failures.some(line => line.includes('sync missing')));
  assert.ok(result.sync.written > 6);
  assert.ok(!stdout.includes('probe-secret-token'));
});
