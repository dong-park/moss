/**
 * 격리된 크롬을 띄우고 CDP 로 다룬다. 의존성 없이 Node 내장 WebSocket 만 쓴다(Node 22 이상).
 * 프로필은 임시 폴더라 사용자의 크롬·로그인·보드와 섞이지 않는다.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEFAULT_CHROME =
  process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "google-chrome";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome({ headless = true, width, height, dpr }) {
  const profile = mkdtempSync(join(tmpdir(), "moss-perf-"));
  const args = [
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    // 가려지거나 뒤로 간 창도 rAF 를 늦추지 않는다. 그래도 기록마다 visibility 를 확인한다.
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    "--disable-features=CalculateNativeWinOcclusion,BatterySaverModeAvailable,HighEfficiencyModeAvailable,Translate",
    `--window-size=${width},${height}`,
    ...(headless ? ["--headless=new", `--force-device-scale-factor=${dpr}`] : []),
    "about:blank",
  ];
  const bin = process.env.CHROME_PATH ?? DEFAULT_CHROME;
  // 창을 띄울 때 맥에서는 open -g 로 뒤에 띄워 쓰던 창의 포커스를 뺏지 않는다.
  const child = !headless && process.platform === "darwin"
    ? spawn("open", ["-g", "-n", "-W", "-a", bin.replace(/\/Contents\/MacOS\/.*$/, ""), "--args", ...args], { stdio: "ignore" })
    : spawn(bin, args, { stdio: "ignore" });
  const wsUrl = await (async () => {
    for (let i = 0; i < 200; i++) {
      try {
        const [port, path] = readFileSync(join(profile, "DevToolsActivePort"), "utf8").trim().split("\n");
        if (path) return `ws://127.0.0.1:${port}${path}`;
      } catch { /* 아직 안 떴다 */ }
      await sleep(100);
    }
    throw new Error(`크롬이 뜨지 않았다: ${bin}`);
  })();
  const browser = await connect(wsUrl);
  const close = async () => {
    await browser.send("Browser.close").catch(() => {});
    await Promise.race([new Promise((r) => child.once("exit", r)), sleep(5000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  const newPage = async () => {
    const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
    return pageOf(browser, sessionId);
  };
  return { browser, newPage, close };
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("CDP 연결 실패")); });
  let seq = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id !== undefined) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p?.reject(new Error(`${p.method}: ${msg.error.message}`));
      else p?.resolve(msg.result);
    } else for (const l of listeners) l(msg);
  };
  ws.onclose = () => { for (const p of pending.values()) p.reject(new Error("CDP 연결이 끊겼다")); };
  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject, method });
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
    on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

function pageOf(browser, sessionId) {
  const send = (method, params) => browser.send(method, params, sessionId);
  const on = (method, fn) => browser.on((m) => { if (m.sessionId === sessionId && m.method === method) fn(m.params); });
  const evaluate = async (fn, arg) => {
    const expression = typeof fn === "string" ? fn : `(${fn})(${JSON.stringify(arg) ?? ""})`;
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r.result.value;
  };
  const waitFor = async (fn, arg, timeout = 30_000) => {
    const end = Date.now() + timeout;
    for (;;) {
      const v = await evaluate(fn, arg).catch(() => false);
      if (v) return v;
      if (Date.now() > end) throw new Error(`기다리다 끝났다: ${String(fn).slice(0, 120)}`);
      await sleep(100);
    }
  };
  /** 트레이스를 켜고 끄는 함수를 돌려준다. 끄면 이벤트 배열이 온다. */
  const trace = async (categories) => {
    const events = [];
    const offData = on("Tracing.dataCollected", (p) => { for (const e of p.value) events.push(e); });
    await send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: categories, excludedCategories: ["*"] } });
    return async () => {
      const done = new Promise((r) => { const off = on("Tracing.tracingComplete", () => { off(); r(); }); });
      await send("Tracing.end");
      await done;
      offData();
      return events;
    };
  };
  const onTick = (fn) => on("Runtime.bindingCalled", (p) => { if (p.name === "__perfTick") fn(); });
  return { send, on, onTick, evaluate, waitFor, trace };
}
