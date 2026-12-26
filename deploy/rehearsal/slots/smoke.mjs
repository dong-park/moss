// Real smoke for N8: public web identity through the proxy, API health, normal login,
// two sync clients writing each other's values, and a fresh client reading them back.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const [configPath, packagePath] = process.argv.slice(2);
const config = JSON.parse(await readFile(configPath, 'utf8'));
const { createClient } = await import(pathToFileURL(resolve(new URL('../client.mjs', import.meta.url).pathname)).href);

async function checked(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${new URL(url).pathname}`);
  return response;
}

const checks = {};
const webUrl = config.webUrl.replace(/\/$/, '');
const apiUrl = config.api.replace(/\/$/, '');
const deployment = await (await checked(`${webUrl}/api/deployment`)).json();
if (deployment.status !== 'ready' || deployment.sha !== config.expectedWebSha) {
  throw new Error(`web deployment mismatch: status=${deployment.status} sha=${deployment.sha} expected=${config.expectedWebSha}`);
}
checks.web_deployment = deployment;
const health = await (await checked(`${apiUrl}/health`)).json();
if (health.status !== 'ok') throw new Error(`server health mismatch: ${health.status}`);
checks.server_health = health;

const client = await createClient(packagePath);
const runId = `smoke-${config.runId}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const keyA = `${runId}-a`;
const keyB = `${runId}-b`;
try {
  checks.login = await client.run('init', {
    api: apiUrl,
    sync: config.sync,
    board: config.board,
    email: config.email,
    password: config.password,
    terms: config.terms,
    signup: false,
  });
  await client.run('pair');
  await client.run('write', { index: 0, key: keyA, value: runId });
  await client.run('write', { index: 1, key: keyB, value: runId });
  await client.run('assert', { values: { [keyA]: runId, [keyB]: runId } });
  checks.two_clients = { keyA, keyB };
  await client.run('close');
  await client.run('pair');
  checks.fresh_read = await client.run('assert', { values: { [keyA]: runId, [keyB]: runId } });
  await client.run('close');
} finally {
  try { await client.close(); } catch {}
}
process.stdout.write(JSON.stringify({ ok: true, checks }) + '\n');
