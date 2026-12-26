import { randomUUID } from 'node:crypto';
import { loadSyncPackages } from './packages.mjs';

const DEFAULT_DURATION_MS = 20000;
const DEFAULT_WRITE_INTERVAL_MS = 500;
const HANDSHAKE_TIMEOUT_MS = 10000;
const SETTLE_TIMEOUT_MS = 5000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (predicate()) return true;
    await sleep(50);
  }
  return predicate();
}

function mergeIntervals(intervals) {
  const sorted = intervals.filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged.map(([start, end]) => Math.round(end - start));
}

export async function probeSync({
  url,
  board,
  token,
  durationMs = DEFAULT_DURATION_MS,
  writeIntervalMs = DEFAULT_WRITE_INTERVAL_MS,
  packages,
}) {
  if (!url) throw new Error('sync url is required');
  if (!board) throw new Error('board id is required');
  if (typeof token !== 'string' || token.length === 0) throw new Error('sync token is required');
  const { Y, HocuspocusProvider, HocuspocusProviderWebsocket } = packages ?? await loadSyncPackages();
  const runId = randomUUID();
  const prefix = `probe-${runId}-`;
  const intervals = [];
  let stopped = false;
  let written = 0;

  function createClient() {
    const doc = new Y.Doc();
    const websocketProvider = new HocuspocusProviderWebsocket({
      url,
      WebSocketPolyfill: WebSocket,
      delay: 1000,
      minDelay: 1000,
      maxDelay: 3000,
      jitter: true,
    });
    const state = { doc, websocketProvider, syncedOnce: false, disconnectedAt: null, authFailed: false };
    const markDisconnected = () => {
      if (stopped || !state.syncedOnce || state.disconnectedAt !== null) return;
      state.disconnectedAt = Date.now();
    };
    const provider = new HocuspocusProvider({
      name: board,
      document: doc,
      websocketProvider,
      token,
      onSynced: () => {
        if (stopped) return;
        state.syncedOnce = true;
        if (state.disconnectedAt !== null) {
          intervals.push([state.disconnectedAt, Date.now()]);
          state.disconnectedAt = null;
        }
      },
      onStatus: ({ status }) => {
        if (status === 'disconnected') markDisconnected();
      },
      onDisconnect: () => markDisconnected(),
      onAuthenticationFailed: () => {
        state.authFailed = true;
      },
    });
    state.provider = provider;
    provider.attach();
    return state;
  }

  function destroyClient(state) {
    if (state.destroyed) return;
    state.destroyed = true;
    state.provider.destroy();
    state.websocketProvider.destroy();
    state.doc.destroy();
  }

  function writeNumber(state, number) {
    const key = `${prefix}${number}`;
    const now = Date.now();
    state.doc.transact(() => {
      const note = new Y.Map();
      for (const [field, value] of Object.entries({
        id: key,
        boardId: board,
        kind: 'text',
        x: 10,
        y: 20,
        width: 240,
        height: 120,
        content: `probe ${number}`,
        title: 'Deploy probe',
        createdAt: now,
        updatedAt: now,
      })) note.set(field, value);
      state.doc.getMap('notes').set(key, note);
    });
  }

  const writers = [createClient(), createClient()];
  let reader;
  try {
    await waitFor(() => writers.every(client => client.provider.isSynced || client.authFailed), HANDSHAKE_TIMEOUT_MS);
    if (writers.some(client => client.authFailed)) throw new Error('sync authentication failed');
    if (!writers.every(client => client.provider.isSynced)) throw new Error('sync handshake timed out');

    const startAt = Date.now();
    const endAt = startAt + durationMs;
    const write = () => {
      const number = written++;
      writeNumber(writers[number % 2], number);
    };
    write();
    const timer = setInterval(() => {
      if (Date.now() < endAt) write();
    }, writeIntervalMs);
    await sleep(Math.max(0, endAt - Date.now()));
    clearInterval(timer);

    await waitFor(() => writers.every(client => client.authFailed || client.provider.isSynced), SETTLE_TIMEOUT_MS);
    await sleep(300);
    stopped = true;
    const endTime = Date.now();
    for (const client of writers) {
      if (client.disconnectedAt !== null) intervals.push([client.disconnectedAt, endTime]);
    }
    for (const client of writers) destroyClient(client);

    reader = createClient();
    await waitFor(() => reader.provider.isSynced || reader.authFailed, HANDSHAKE_TIMEOUT_MS);
    if (reader.authFailed) throw new Error('sync authentication failed');
    if (!reader.provider.isSynced) throw new Error('fresh reader sync timed out');
    const notes = reader.doc.getMap('notes');
    const present = new Set();
    for (const key of notes.keys()) {
      if (!key.startsWith(prefix)) continue;
      const number = Number(key.slice(prefix.length));
      if (Number.isInteger(number) && number >= 0 && number < written) present.add(number);
    }
    return {
      gaps_ms: mergeIntervals(intervals),
      missing: written - present.size,
      written,
      found: present.size,
    };
  } finally {
    stopped = true;
    for (const client of writers) {
      try { destroyClient(client); } catch {}
    }
    if (reader) {
      try { destroyClient(reader); } catch {}
    }
  }
}
