import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { probeHttp } from './http.mjs';

const run = promisify(execFile);
const probePath = fileURLToPath(new URL('./run.mjs', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  server.closeAllConnections?.();
  return new Promise(resolve => server.close(resolve));
}

async function stopFor(server, port, durationMs) {
  await close(server);
  await sleep(durationMs);
  const restarted = createServer((request, response) => { response.writeHead(200); response.end('ok'); });
  await listen(restarted, port);
  return restarted;
}

test('http probe measures a 3 second server stop as 2.5 to 3.5 seconds', async t => {
  let server = createServer((request, response) => { response.writeHead(200); response.end('ok'); });
  const port = await listen(server, 0);
  const url = `http://127.0.0.1:${port}/health`;
  t.after(() => close(server));
  const probing = probeHttp({ urls: [url], intervalMs: 200, durationMs: 7000 });
  await sleep(1000);
  server = await stopFor(server, port, 3000);
  const result = await probing;
  assert.ok(result[url].longest_failure_ms >= 2500, `longest failure ${result[url].longest_failure_ms}ms`);
  assert.ok(result[url].longest_failure_ms <= 3500, `longest failure ${result[url].longest_failure_ms}ms`);
  assert.ok(result[url].failures > 0);
  assert.ok(result[url].fresh.failures > 0);
  assert.ok(result[url].reused.failures > 0);
});

test('http probe reports zero failures when the server stays up', async t => {
  const server = createServer((request, response) => { response.writeHead(200); response.end('ok'); });
  const port = await listen(server, 0);
  const url = `http://127.0.0.1:${port}/health`;
  t.after(() => close(server));
  const result = await probeHttp({ urls: [url], intervalMs: 100, durationMs: 1500 });
  assert.equal(result[url].failures, 0);
  assert.equal(result[url].longest_failure_ms, 0);
  assert.ok(result[url].requests >= 20, `requests ${result[url].requests}`);
  assert.ok(result[url].fresh.requests >= 10);
  assert.ok(result[url].reused.requests >= 10);
});

test('http probe counts 5xx as failure but not 4xx', async t => {
  const server = createServer((request, response) => {
    response.writeHead(request.url === '/bad' ? 500 : 404);
    response.end('x');
  });
  const port = await listen(server, 0);
  t.after(() => close(server));
  const bad = `http://127.0.0.1:${port}/bad`;
  const missing = `http://127.0.0.1:${port}/missing`;
  const result = await probeHttp({ urls: [bad, missing], intervalMs: 100, durationMs: 500 });
  assert.equal(result[bad].failures, result[bad].requests);
  assert.ok(result[bad].longest_failure_ms >= 300);
  assert.equal(result[missing].failures, 0);
});

test('a slow response does not delay the next request', async t => {
  const server = createServer((request, response) => {
    setTimeout(() => { response.writeHead(200); response.end('late'); }, 800);
  });
  const port = await listen(server, 0);
  const url = `http://127.0.0.1:${port}/slow`;
  t.after(() => close(server));
  const result = await probeHttp({ urls: [url], intervalMs: 100, durationMs: 300 });
  assert.ok(result[url].requests >= 6, `requests ${result[url].requests}`);
});

test('a response taking longer than the timeout counts as a failure', async t => {
  const server = createServer((request, response) => {
    setTimeout(() => { response.writeHead(200); response.end('late'); }, 2000);
  });
  const port = await listen(server, 0);
  const url = `http://127.0.0.1:${port}/hang`;
  t.after(() => close(server));
  const result = await probeHttp({ urls: [url], intervalMs: 100, durationMs: 200, requestTimeoutMs: 150 });
  assert.equal(result[url].failures, result[url].requests);
  assert.ok(result[url].longest_failure_ms >= 100);
});

test('cli prints one json line and exits 1 above the http threshold', async t => {
  const server = createServer((request, response) => { response.writeHead(500); response.end('down'); });
  const port = await listen(server, 0);
  const url = `http://127.0.0.1:${port}/health`;
  t.after(() => close(server));
  const args = [probePath, '--http', url, '--interval-ms', '100', '--duration-ms', '300'];
  await assert.rejects(run(process.execPath, args), error => {
    assert.equal(error.code, 1);
    const lines = error.stdout.trim().split('\n');
    assert.equal(lines.length, 1);
    const result = JSON.parse(lines[0]);
    assert.equal(result.ok, false);
    assert.ok(result.http[url].failures > 0);
    return true;
  });
  const { stdout } = await run(process.execPath, [...args, '--max-http-failures', '1000']);
  const result = JSON.parse(stdout.trim());
  assert.equal(result.ok, true);
});

test('a response cut off mid-body counts as a failure', async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-length': '100' });
    response.write('half');
    setTimeout(() => response.destroy(), 20);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    const result = await probeHttp({ urls: [url], durationMs: 500, intervalMs: 100 });
    assert.equal(result[url].failures, result[url].requests);
    assert.ok(result[url].requests > 0);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
