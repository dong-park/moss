/**
 * 기록(JSON)을 마크다운 표로 낸다.
 *   node scripts/perf/report.mjs scripts/perf/out/desktop.json            동작별 수치표
 *   node scripts/perf/report.mjs scripts/perf/out/exp.json --compare      실험 조건별 앞뒤 비교
 *   ... --slim out.json                                                    프레임 원본을 뺀 요약을 저장
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { median } from "./stats.mjs";

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: { compare: { type: "boolean", default: false }, slim: { type: "string" } },
});
const files = positionals.map((f) => JSON.parse(readFileSync(f, "utf8")));
const VIEW = { work: "일하는 배율", fit: "전체 보기" };
/** vsync 시각이 1ms 안팎으로 흔들린다. 한 프레임 놓침(33.3)과는 멀어 1ms 를 봐준다. */
const LIMIT = 1000 / 60 + 1;

const groups = (rs, ...keys) => {
  const m = new Map();
  for (const r of rs) {
    const k = keys.map((x) => r[x]).join("|");
    m.set(k, [...(m.get(k) ?? []), r]);
  }
  return [...m.values()];
};
const stat = (rs, k, d = 1) => {
  const xs = rs.map((r) => r[k]);
  const f = (n) => +n.toFixed(d);
  const lo = Math.min(...xs), hi = Math.max(...xs);
  return { mid: f(median(xs)), lo: f(lo), hi: f(hi), text: lo.toFixed(d) === hi.toFixed(d) ? `${f(median(xs))}` : `${f(median(xs))} (${f(lo)}–${f(hi)})` };
};
const total = (rs, k) => rs.reduce((a, r) => a + r[k], 0);

for (const { env, labels, results } of files) {
  const ok = results.filter((r) => !r.error && !r.discard);
  const bad = results.filter((r) => r.error || r.discard);
  console.log(`\n측정: ${env.when} · 커밋 ${env.commit} · ${env.browser}${env.headless ? " (headless, 실제 GPU)" : ""} · ${env.gpu}`);
  console.log(`기기: ${env.device} · ${env.host} · 화면 ${env.screen.width}×${env.screen.height} @${env.screen.dpr}x · 60Hz · CPU 감속 ${env.cpuThrottle}배 · 입력 ${env.input === "frame" ? "프레임당 1번" : `${env.input}Hz`}`);
  if (bad.length) console.log(`버린 기록 ${bad.length}개: ${bad.map((r) => `${r.cards}/${r.view}/${r.action} ${r.error ?? "탭이 가려짐"}`).join("; ")}`);
  if (o.compare) {
    console.log("\n| 카드 | 배율 | 동작 | 조건 | 놓친 프레임 % | p95 ms | 메인 스레드 ms/프레임 | 스크립트 | 스타일 | 50ms 넘는 멈춤(합) |\n|---|---|---|---|---|---|---|---|---|---|");
    for (const rs of groups(ok, "cards", "view", "action", "flag")) {
      const r = rs[0];
      console.log(`| ${r.cards} | ${VIEW[r.view]} | ${labels[r.action]} | ${r.flag} | ${stat(rs, "missed").text} | ${stat(rs, "p95").text} | ${stat(rs, "busy").text} | ${stat(rs, "script").text} | ${stat(rs, "style").text} | ${total(rs, "over50")} |`);
    }
    continue;
  }
  for (const byView of groups(ok, "view")) {
    console.log(`\n### ${VIEW[byView[0].view]}\n`);
    console.log("| 동작 | 카드(화면에 뜬 수) | p50 | p95 | 최대 | 놓친 프레임 % | 50ms 넘는 멈춤 | 긴 작업(>50ms) | 놓은 뒤 최대 | 메인 ms/프레임 | 목표 |\n|---|---|---|---|---|---|---|---|---|---|---|");
    for (const byAction of groups(byView, "action")) for (const rs of groups(byAction, "cards")) {
      const r = rs[0];
      const p95 = stat(rs, "p95");
      const pass = p95.mid <= LIMIT && total(rs, "over50") === 0;
      const why = [p95.mid > LIMIT && "95%", total(rs, "over50") > 0 && "멈춤"].filter(Boolean).join("·");
      console.log(`| ${labels[r.action]} | ${r.cards} (${r.mounted}) | ${stat(rs, "p50").mid} | ${p95.text} | ${stat(rs, "max").text} | ${stat(rs, "missed").text} | ${total(rs, "over50")}회/${rs.length}번 | ${total(rs, "long")} | ${stat(rs, "afterMax").text} | ${stat(rs, "busy").text} | ${pass ? "채움" : `못 채움(${why})`} |`);
    }
  }
}
if (o.slim) {
  const slim = files.map(({ env, labels, results }) => ({ env, labels, results: results.map(({ raw, breakdown, ...r }) => ({ ...r, ...(breakdown ? { breakdown } : {}), rafs: raw?.frames.length })) }));
  writeFileSync(o.slim, JSON.stringify(slim));
}
