import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../../', import.meta.url)));

export async function loadSyncPackages() {
  let lastError;
  for (const workspace of ['web', 'sync']) {
    try {
      const require = createRequire(resolve(root, workspace, 'package.json'));
      const Y = await import(pathToFileURL(require.resolve('yjs')).href);
      const provider = await import(pathToFileURL(require.resolve('@hocuspocus/provider')).href);
      return { Y, HocuspocusProvider: provider.HocuspocusProvider, HocuspocusProviderWebsocket: provider.HocuspocusProviderWebsocket };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('yjs and @hocuspocus/provider are required');
}
