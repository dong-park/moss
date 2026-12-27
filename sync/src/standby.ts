/** Holds the public sync port while this process waits for the leader lock. */
export interface StandbyServer {
  port: number;
  stop(): Promise<void>;
}

export function startStandbyServer(port: number): StandbyServer {
  // Bun's node:http upgrade socket drops raw handshake responses on Bun 1.3.14,
  // so the standby listener is Bun.serve: it answers HTTP and upgrade with 503.
  const server = Bun.serve({
    hostname: "0.0.0.0",
    port,
    fetch() {
      return new Response(null, { status: 503, headers: { Connection: "close" } });
    },
  });
  return {
    port: server.port ?? port,
    stop: () => server.stop(true),
  };
}
