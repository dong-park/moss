export interface ShutdownController {
  /** Stop with a failure exit even if the final persistence pass succeeds. */
  fail(): void;
}

/** Exit status plus the completion marker form the host-verifiable drain proof. */
export function installShutdownHandlers(deps: {
  sha: () => string | undefined;
  stopAccepting: () => void;
  closeControl: () => Promise<void>;
  destroySync: () => Promise<void>;
  /** Called after persistence succeeded and before the completion marker. */
  releaseLock?: () => Promise<void>;
  closeDatabase: () => Promise<void>;
}): ShutdownController {
  let stopping = false;
  let forcedFailure = false;

  const shutdown = async (initialFailure: boolean) => {
    if (stopping) {
      if (initialFailure) forcedFailure = true;
      return;
    }
    stopping = true;
    if (initialFailure) forcedFailure = true;
    // Closing the last listener can empty Bun's event loop while async database
    // work is still pending. Keep it alive until the explicit, proven exit.
    const keepAlive = setInterval(() => {}, 1000);
    deps.stopAccepting();
    let failed = initialFailure;
    let persisted = false;
    try {
      // Both calls begin immediately: no new control or sync work is accepted.
      const [control, drain] = await Promise.allSettled([deps.closeControl(), deps.destroySync()]);
      if (control.status === "rejected") failed = true;
      if (drain.status === "rejected") failed = true;
      else persisted = true;
    } catch {
      failed = true;
    }
    if (persisted && deps.releaseLock !== undefined) {
      try {
        await deps.releaseLock();
      } catch {
        // The dedicated connection still closes with the process, releasing the session lock.
      }
    }
    try {
      await deps.closeDatabase();
    } catch {
      failed = true;
    }
    // An unversioned manual build reports sha null; the host requires its exact release SHA anyway.
    const sha = deps.sha() || undefined;
    if (sha !== undefined && (sha.length !== 40 || !/^[0-9a-fA-F]{40}$/.test(sha))) failed = true;
    if (forcedFailure) failed = true;
    // Do not include database errors, board IDs, tokens or other user data.
    const event = failed ? "moss_sync_shutdown_failed" : "moss_sync_shutdown_complete";
    console.log(JSON.stringify({ event, sha: sha ?? null }));
    clearInterval(keepAlive);
    process.exit(failed ? 1 : 0);
  };

  process.on("SIGINT", () => void shutdown(false));
  process.on("SIGTERM", () => void shutdown(false));
  return {
    fail: () => {
      forcedFailure = true;
      void shutdown(true);
    },
  };
}
