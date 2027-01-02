/**
 * moss 캔버스 끊김 측정기. 쓰는 법은 README.md.
 *   node scripts/perf/measure.mjs --cards 30,200,500 --views work,fit --reps 5
 */
import { execSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg, release, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { ACTIONS, PHONE_ACTIONS } from "./actions.mjs";
import { launchChrome, sleep } from "./chrome.mjs";
import { resolveVariant } from "./experiments.mjs";
import { breakdown, summarize } from "./stats.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const { values: o } = parseArgs({
  options: {
    cards: { type: "string", default: "30,200,500" },
    views: { type: "string", default: "work,fit" }, // work = 100% 배율, fit = 앱이 처음 맞춰 주는 전체 보기
    actions: { type: "string" },
    reps: { type: "string", default: "5" },
    device: { type: "string", default: "desktop" }, // desktop | phone
    cpu: { type: "string" }, // CPU 감속 배율. desktop 1, phone 4
    input: { type: "string", default: "frame" }, // frame = 프레임당 입력 1번(크롬), 숫자 = 묶지 않은 Hz
    flags: { type: "string", default: "" }, // experiments.mjs 의 이름. base 는 모두 끔. 쉼표로 여러 조건을 번갈아 잰다
    app: { type: "string", default: resolve(HERE, "../..") }, // next build 가 끝난 web 폴더
    port: { type: "string", default: "3391" },
    seed: { type: "string", default: join(HERE, "out/seed.json") },
    out: { type: "string", default: join(HERE, "out") },
    name: { type: "string", default: "run" },
    headful: { type: "boolean", default: false },
    trace: { type: "boolean", default: false }, // 트레이스로 원인을 나눈다. 트레이스 비용이 있어 수치표에는 쓰지 않는다
    track: { type: "boolean", default: false }, // 프레임마다 배율도 적는다(휠 확대가 계단인지 볼 때)
    verify: { type: "boolean", default: false }, // 대상이 정말 움직였는지 본다. 감시 비용이 있어 잴 때는 끈다
    shots: { type: "boolean", default: false },
  },
});
const phone = o.device === "phone";
const cpu = Number(o.cpu ?? (phone ? 4 : 1));
const screen = phone ? { width: 390, height: 844, dpr: 3 } : { width: 1440, height: 900, dpr: 2 };
const table = phone ? PHONE_ACTIONS : ACTIONS;
const actionIds = o.actions ? o.actions.split(",") : Object.keys(table);
const variants = o.flags ? o.flags.split(",") : [""];
const reps = Number(o.reps);
const boards = JSON.parse(readFileSync(o.seed, "utf8")).boards.filter((b) => o.cards.split(",").includes(String(b.total)));
const base = `http://127.0.0.1:${o.port}`;
mkdirSync(o.out, { recursive: true });

const server = spawn(process.execPath, [join(o.app, "node_modules/next/dist/bin/next"), "start", "-p", o.port, "-H", "127.0.0.1"], {
  cwd: o.app, stdio: "ignore",
});
server.on("exit", (code) => { if (code) { console.error(`next start 가 끝났다(${code}). ${o.app} 에서 빌드했는지, ${o.port} 포트가 비었는지 본다.`); process.exit(1); } });
const chrome = await launchChrome({ ...screen, headless: !o.headful });

const results = [];
try {
  for (let i = 0; ; i++) {
    if (await fetch(base).then((r) => r.ok, () => false)) break;
    if (i > 100) throw new Error("서버가 뜨지 않았다");
    await sleep(100);
  }
  const page = await chrome.newPage();
  for (const d of ["Page", "Runtime", "Performance"]) await page.send(`${d}.enable`);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: readFileSync(join(HERE, "recorder.js"), "utf8") });
  await page.send("Runtime.addBinding", { name: "__perfTick" });
  if (phone) {
    await page.send("Emulation.setDeviceMetricsOverride", { width: screen.width, height: screen.height, deviceScaleFactor: screen.dpr, mobile: true });
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await page.send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" });
  }
  await seedBrowser(page);
  const version = await chrome.browser.send("Browser.getVersion");
  const { gpu } = await chrome.browser.send("SystemInfo.getInfo");
  console.log(version.product, gpu.auxAttributes?.glRenderer ?? gpu.devices[0]?.deviceString);

  for (const board of boards) {
    for (const view of o.views.split(",")) {
      // 조건마다 새로 연 탭이 아니라 같은 탭을 다시 불러 쓴다. 조건을 번갈아 재서 발열 같은 흐름이 한쪽에 몰리지 않게 한다.
      const rounds = variants.length > 1 ? reps : 1;
      const perRound = variants.length > 1 ? 1 : reps;
      for (let round = 0; round < rounds; round++) {
        const order = round % 2 ? [...variants].reverse() : variants;
        for (const flag of order) {
          await openBoard(page, board, flag);
          const fitted = await page.evaluate(() => window.__perf.view());
          const c = { w: screen.width, h: await page.evaluate(() => innerHeight), view, hz: o.input === "frame" ? "frame" : Number(o.input) };
          const wanted = view === "fit" ? { scale: fitted.scale, cx: 0, cy: 0 } : { scale: phone ? 0.5 : 1, cx: phone ? -100 : 0, cy: 0 };
          await page.send("Emulation.setCPUThrottlingRate", { rate: cpu });
          for (let k = 0; k < perRound; k++) {
            for (const id of actionIds) {
              const rep = rounds > 1 ? round : k;
              try {
                const r = await runOnce(page, id, c, wanted, { board, view, flag, rep });
                results.push(r);
              } catch (e) {
                console.error(`실패 ${board.total} ${view} ${id} ${flag}: ${e.message}`);
                results.push({ cards: board.total, view, action: id, flag, rep, error: e.message });
                await openBoard(page, board, flag);
              }
            }
          }
          await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
        }
      }
    }
  }

  const env = {
    when: new Date().toISOString(), commit: git("rev-parse --short HEAD"), browser: version.product, headless: !o.headful,
    device: phone ? "폰 에뮬레이션(실기기 아님)" : "데스크톱", cpuThrottle: cpu, input: o.input, screen, gpu: gpu.auxAttributes?.glRenderer,
    host: `${cpus()[0].model} ${cpus().length}코어 ${Math.round(totalmem() / 2 ** 30)}GB, ${process.platform} ${release()}`,
    load: loadavg().map((n) => +n.toFixed(2)),
    counts: Object.fromEntries(boards.map((b) => [b.total, b.counts])),
  };
  const file = join(o.out, `${o.name}.json`);
  writeFileSync(file, JSON.stringify({ env, labels: Object.fromEntries(actionIds.map((a) => [a, table[a].label])), results }));
  console.log(`\n저장: ${file}`);
} finally {
  await chrome.close();
  server.removeAllListeners("exit");
  server.kill();
}

function git(cmd) {
  try { return execSync(`git ${cmd}`, { cwd: HERE }).toString().trim(); } catch { return ""; }
}

async function goto(page, url) {
  const loaded = new Promise((r) => { const off = page.on("Page.loadEventFired", () => { off(); r(); }); });
  await page.send("Page.navigate", { url });
  await loaded;
}

/** 앱을 한 번 띄워 저장소를 만들게 한 뒤, 가짜 로그인 세션과 시험 보드를 넣는다. 토큰은 이 프로필에서만 통하는 빈 값이다. */
async function seedBrowser(page) {
  await goto(page, base);
  await page.waitFor(async () => {
    const names = (await indexedDB.databases()).map((d) => d.name);
    if (!names.includes("moss") || !names.includes("moss-session")) return false;
    const db = await new Promise((r, j) => { const q = indexedDB.open("moss"); q.onsuccess = () => r(q.result); q.onerror = j; });
    const s = await new Promise((r) => { const q = db.transaction("settings").objectStore("settings").get("singleton"); q.onsuccess = () => r(q.result); });
    db.close();
    return !!s?.systemBoardMigratedAt;
  });
  for (const b of boards) {
    await page.evaluate(async ({ board, notes, connections, photos, update }) => {
      const open = (name, upgrade) => new Promise((r, j) => {
        const q = indexedDB.open(name, upgrade ? 1 : undefined);
        if (upgrade) q.onupgradeneeded = () => upgrade(q.result);
        q.onsuccess = () => r(q.result);
        q.onerror = () => j(q.error);
      });
      const done = (tx) => new Promise((r, j) => { tx.oncomplete = r; tx.onabort = () => j(tx.error); });
      const b64 = (v) => btoa(JSON.stringify(v)).replace(/=+$/, "");
      const jwt = `${b64({ alg: "none" })}.${b64({ sub: "perf", exp: 4102444800 })}.x`;
      const s = await open("moss-session");
      const stx = s.transaction("session", "readwrite");
      stx.objectStore("session").put({ key: "current", session: { accessToken: jwt, refreshToken: jwt, user: { id: "perf", name: "측정", avatar: null } } });
      await done(stx);
      s.close();
      const db = await open("moss");
      const tx = db.transaction(["boards", "notes", "connections"], "readwrite");
      tx.objectStore("boards").put(board);
      for (const n of notes) tx.objectStore("notes").put(n);
      for (const c of connections) tx.objectStore("connections").put(c);
      await done(tx);
      db.close();
      const y = await open(`moss-board-${board.id}`, (d) => { d.createObjectStore("updates", { autoIncrement: true }); d.createObjectStore("custom"); });
      const ytx = y.transaction("updates", "readwrite");
      ytx.objectStore("updates").add(Uint8Array.from(atob(update), (c) => c.charCodeAt(0)));
      await done(ytx);
      y.close();
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("moss-attachments", { create: true });
      for (const p of photos) {
        const cv = new OffscreenCanvas(p.w, p.h);
        const g = cv.getContext("2d");
        const grad = g.createLinearGradient(0, 0, p.w, p.h);
        grad.addColorStop(0, `hsl(${p.hue} 60% 70%)`);
        grad.addColorStop(1, `hsl(${(p.hue + 80) % 360} 50% 30%)`);
        g.fillStyle = grad;
        g.fillRect(0, 0, p.w, p.h);
        for (let i = 0; i < 900; i++) {
          g.fillStyle = `hsl(${(p.hue + i * 7) % 360} 60% ${20 + (i % 60)}% / .35)`;
          g.fillRect((i * 7919) % p.w, (i * 104729) % p.h, p.w / 12, p.h / 15);
        }
        const w = await (await dir.getFileHandle(p.file, { create: true })).createWritable();
        await w.write(await cv.convertToBlob({ type: "image/jpeg", quality: 0.85 }));
        await w.close();
      }
    }, b);
  }
}

async function openBoard(page, board, flag) {
  await goto(page, `${base}/legal/terms`); // 앱 상태를 비운다.
  await page.evaluate(({ flags, css }) => {
    localStorage.setItem("moss:perfFlags", flags);
    localStorage.setItem("moss:perfCss", css);
  }, resolveVariant(flag));
  await goto(page, `${base}/b/${board.board.id}`);
  await page.waitFor(() => !!document.querySelector('[data-card-id="t-memo"]') && document.querySelector("[data-canvas-world]")?.dataset.boardTransitioning === "false", null, 60_000);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await sleep(1200);
  // 200장부터 뜨는 안내 토스트(6초)가 기록에 섞이지 않게 먼저 닫는다.
  await page.evaluate(() => document.querySelectorAll('[aria-label="notifications"] button:last-child').forEach((b) => b.click()));
  await sleep(600);
}

async function runOnce(page, id, c, wanted, { board, view, flag, rep }) {
  const a = table[id];
  const v = await page.evaluate((w) => window.__perf.setView(w), wanted);
  await a.before?.(page, c);
  await sleep(450); // 앞 동작의 저장(300ms 뒤)과 남은 그리기가 끝나게 둔다.
  const mounted = await page.evaluate(() => document.querySelectorAll("[data-card-id]").length);
  if (o.shots && rep === 0) await shot(page, `${o.name}-${board.total}-${view}-${id}-before`);
  const stopTrace = o.trace ? await page.trace(["devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "blink.user_timing", "cc", "benchmark", "toplevel", "gpu", "__metadata"]) : null;
  await page.evaluate((t) => window.__perf.start(t), o.track);
  if (o.verify) await page.evaluate(() => window.__perf.watch());
  const m0 = await metrics(page);
  await a.run(page, c);
  const m1 = await metrics(page);
  if (o.shots && rep === 0) await shot(page, `${o.name}-${board.total}-${view}-${id}-end`);
  await sleep(700); // 놓은 뒤의 쓰기·미러 저장까지 담는다.
  if (o.verify) console.log("   움직인 범위(월드 px):", JSON.stringify(await page.evaluate(() => window.__perf.travel())));
  const raw = await page.evaluate(() => window.__perf.stop());
  const mountedAfter = await page.evaluate(() => document.querySelectorAll("[data-card-id]").length);
  const events = stopTrace ? await stopTrace() : null;
  await a.after?.(page, c);
  const s = summarize(raw);
  // 메인 스레드가 프레임마다 평균 몇 ms 일했는지. 간격은 16.7 의 배수로만 나와 작은 차이를 못 보여 준다.
  const per = (k) => +(((m1[k] - m0[k]) * 1000) / s.n).toFixed(2);
  s.busy = per("TaskDuration");
  s.script = per("ScriptDuration");
  s.style = per("RecalcStyleDuration");
  s.layout = per("LayoutDuration");
  const r = { cards: board.total, view, action: id, flag, rep, scale: +v.scale.toFixed(3), mounted, mountedAfter, ...s, raw };
  if (events) {
    r.breakdown = breakdown(events);
    writeFileSync(join(o.out, `${o.name}-${board.total}-${view}-${id}${flag ? `-${flag}` : ""}.trace.json.gz`), gzipSync(JSON.stringify({ traceEvents: events })));
  }
  console.log(
    `${board.total}장 ${view} ${id}${flag ? ` [${flag}]` : ""} #${rep} 카드DOM ${mounted} 배율 ${r.scale} | 간격 p50 ${s.p50} p95 ${s.p95} 최대 ${s.max} | 메인 ${s.busy} (스크립트 ${s.script} 스타일 ${s.style} 레이아웃 ${s.layout}) | 놓친 ${s.missed}% 긴작업 ${s.long} 놓은뒤 ${s.afterMax} | 입력/프레임 ${s.perFrame}${s.discard ? " 버림" : ""}`,
  );
  if (r.breakdown) console.log("   ", JSON.stringify(r.breakdown));
  return r;
}

async function metrics(page) {
  const { metrics: m } = await page.send("Performance.getMetrics");
  return Object.fromEntries(m.map((x) => [x.name, x.value]));
}

async function shot(page, name) {
  const { data } = await page.send("Page.captureScreenshot", { format: "jpeg", quality: 60 });
  writeFileSync(join(o.out, `${name}.jpg`), Buffer.from(data, "base64"));
}
