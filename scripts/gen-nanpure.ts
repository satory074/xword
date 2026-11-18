// ナンプレの問題生成 CLI。
//   npm run gen:nanpure -- --date 2026-11-23 --days 30 [--force] [--dry] [--out DIR]
//   npm run gen:nanpure -- --sample 200   # 段階ごとに抜けるだけ抜いた候補を作り、分布を出す（level.ts の範囲を決め直すとき）
// 出力: <out>/<date>.json（解答入り。公開リポに入れない）と <out>/preview.html。段階は曜日で決まる（level.ts）
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { addDays, isDateKey, jstDateKey } from "../src/lib/date";
import { LEVEL_NAME, type Level } from "../src/lib/nanpure/level";
import { grade } from "../src/lib/nanpure/logic";
import { digOnce, generateNanpure, validateNanpure } from "./nanpure/generate";
import { DEFAULT_NANPURE_OUT, readNanpureDir } from "./nanpure/io";
import { renderNanpurePreview } from "./nanpure/preview";

const { values } = parseArgs({
  options: {
    date: { type: "string" },
    days: { type: "string", default: "1" },
    dry: { type: "boolean", default: false },
    force: { type: "boolean", default: false },
    out: { type: "string", default: DEFAULT_NANPURE_OUT },
    sample: { type: "string" },
  },
});

if (values.sample) {
  const n = Number(values.sample);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--sample が不正: ${values.sample}`);
  const q = (xs: number[], p: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(xs.length * p))]!.toFixed(2) : "-");
  for (const level of [1, 2, 3, 4] as Level[]) {
    const tiers: Record<number, number> = {};
    const br: number[] = [];
    const t0 = Date.now();
    for (let k = 0; k < n; k++) {
      const g = grade(digOnce(1000 + k * 7919 + level, level).givens, 4);
      tiers[g.tier] = (tiers[g.tier] ?? 0) + 1;
      if (g.tier === level) br.push(g.branching);
    }
    br.sort((a, b) => a - b);
    console.log(
      `${LEVEL_NAME[level]}: その段階 ${(((tiers[level] ?? 0) / n) * 100).toFixed(1)}%  序盤の打てる手 10%点 ${q(br, 0.1)} / 中央 ${q(br, 0.5)} / 90%点 ${q(br, 0.9)}` +
        `  段階の内訳 ${JSON.stringify(tiers)}  ${((Date.now() - t0) / n).toFixed(1)} ms/回`,
    );
  }
  process.exit(0);
}

const start = values.date ?? addDays(jstDateKey(Date.now()), 1);
if (!isDateKey(start)) throw new Error(`--date が不正: ${start}`);
const days = Number(values.days);
if (!Number.isInteger(days) || days < 1) throw new Error(`--days が不正: ${values.days}`);
if (!values.dry) mkdirSync(values.out, { recursive: true });

for (let i = 0; i < days; i++) {
  const date = addDays(start, i);
  const path = join(values.out, `${date}.json`);
  if (!values.dry && existsSync(path) && !values.force) {
    console.log(`${date}: 既に存在（--force で上書き）`);
    continue;
  }
  const t0 = Date.now();
  const p = generateNanpure(date);
  const errs = validateNanpure(p);
  if (errs.length) throw new Error(`${date}: 生成結果の検査に失敗: ${errs.join(" / ")}`);
  const g = p.grade;
  console.log(
    `${date}: ${LEVEL_NAME[p.level]} 手がかり ${g.givens} 初手 ${g.initialSingles} 序盤 ${g.branching} 消す手 ${g.elimSteps} 試行 ${p.attempts}（${Date.now() - t0} ms）`,
  );
  if (!values.dry) writeFileSync(path, JSON.stringify({ ...p, generatedAt: new Date().toISOString() }, null, 2) + "\n");
}

if (!values.dry) {
  const all = readNanpureDir(values.out).reverse();
  writeFileSync(join(values.out, "preview.html"), renderNanpurePreview(all));
  console.log(`preview: ${join(values.out, "preview.html")}（${all.length} 問）`);
}
