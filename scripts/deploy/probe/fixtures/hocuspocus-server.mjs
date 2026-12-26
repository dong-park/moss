import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const require = createRequire(resolve(root, 'sync/package.json'));
const { Server } = await import(pathToFileURL(require.resolve('@hocuspocus/server')).href);
const Y = await import(pathToFileURL(require.resolve('yjs')).href);

const port = Number(process.argv[2]);
const dropIndex = process.argv.indexOf('--drop-at');
const dropAt = dropIndex === -1 ? null : Number(process.argv[dropIndex + 1]);
let dropped = false;

function readVarUint(data, offset) {
  let value = 0;
  let multiplier = 1;
  for (;;) {
    const byte = data[offset++];
    value += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) return [value, offset];
    multiplier *= 128;
  }
}

function updateRange(data) {
  if (data.length === 0) return null;
  let position = 0;
  let nameLength;
  [nameLength, position] = readVarUint(data, position);
  position += nameLength;
  let type;
  [type, position] = readVarUint(data, position);
  if (type !== 0) return null;
  let syncType;
  [syncType, position] = readVarUint(data, position);
  if (syncType !== 2) return null;
  let length;
  [length, position] = readVarUint(data, position);
  return { offset: position, length };
}

const stored = new Map();
const server = new Server({
  port,
  address: '127.0.0.1',
  quiet: true,
  stopOnSignals: false,
  debounce: 100,
  maxDebounce: 500,
  async onAuthenticate() {
    return {};
  },
  async onLoadDocument({ documentName }) {
    const state = stored.get(documentName);
    if (state === undefined) return null;
    const document = new Y.Doc();
    Y.applyUpdate(document, state);
    return document;
  },
  async onStoreDocument({ documentName, document }) {
    stored.set(documentName, Y.encodeStateAsUpdate(document));
  },
  beforeHandleMessage({ document, update }) {
    if (dropAt === null || dropped) return;
    const range = updateRange(update);
    if (range === null) return;
    if (document.getMap('notes').size !== dropAt) return;
    update.fill(0, range.offset, range.offset + range.length);
    dropped = true;
  },
});

await server.listen();
process.stdout.write(`LISTENING ${port}\n`);
