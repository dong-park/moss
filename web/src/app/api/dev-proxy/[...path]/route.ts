import type { NextRequest } from "next/server";

function resolveProxyBase(): URL | null {
  const raw = process.env.MOSS_DEV_API_PROXY?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function handleProxy(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const base = resolveProxyBase();
  if (!base) {
    return new Response("Not Found", { status: 404 });
  }

  const { path } = await context.params;
  const reqUrl = new URL(req.url);
  const basePath = base.pathname.replace(/\/$/, "");
  const suffix = path.map((seg) => encodeURIComponent(seg)).join("/");
  const upstream = new URL(
    `${base.origin}${basePath}/${suffix}${reqUrl.search}`,
  );

  const headers = new Headers();
  for (const key of ["authorization", "content-type", "accept"]) {
    const val = req.headers.get(key);
    if (val) headers.set(key, val);
  }

  const init: RequestInit = {
    method: req.method,
    headers,
  };
  if (req.method !== "GET" && req.method !== "HEAD") {
    init.body = await req.arrayBuffer();
  }

  const res = await fetch(upstream, init);
  const outHeaders = new Headers();
  const ct = res.headers.get("content-type");
  if (ct) outHeaders.set("content-type", ct);

  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: outHeaders,
  });
}

export const GET = handleProxy;
export const POST = handleProxy;
export const PUT = handleProxy;
export const PATCH = handleProxy;
export const DELETE = handleProxy;
