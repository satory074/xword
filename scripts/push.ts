// 生成した問題（../xword-private/out/*.json）を Supabase の puzzles テーブルへ upsert する。
//   npm run push                      # 未来日の全ファイル
//   npm run push -- --date 2026-11-10 # 1 日分
//   npm run push -- --dry             # 実行せず一覧だけ
//   npm run push -- --force           # JST 今日以前も対象（solves がある日は拒否）
//   npm run push -- --sql > out.sql   # DB に接続せず upsert SQL を出力（SQL Editor や MCP で流す用）
//   npm run push -- --ng --sql > ../xword-private/ng_words.sql
//                                     # ランキング名の NG 語（../xword-private/ng_words.txt）を入れ替える SQL。
//                                     # 一覧が会話の記録に残らないよう、MCP ではなく SQL Editor で流す
//   npm run push -- --game nanpure --sql > out.sql
//                                     # ナンプレ（../xword-private/nanpure/out/*.json）の upsert SQL。未来日だけ（公開済みは
//                                     # DB が変更を拒否するので --force も受けない）。ナンプレは --sql と --dry だけ
// .env の SUPABASE_SERVICE_ROLE_KEY を使う（RLS をバイパスする鍵。公開しない）
import { createClient } from "@supabase/supabase-js";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { jstDateKey } from "../src/lib/date";
import { DEFAULT_OUT_DIR, NG_WORDS_FILE } from "./gen/bankio";
import type { GeneratedPuzzle } from "./gen/generate";
import { LEVEL_NAME } from "../src/lib/nanpure/level";
import { validateNanpure } from "./nanpure/generate";
import { DEFAULT_NANPURE_OUT, nanpureUpsertSql, readNanpureDir } from "./nanpure/io";

const { values } = parseArgs({
  options: {
    date: { type: "string" },
    out: { type: "string", default: DEFAULT_OUT_DIR },
    dry: { type: "boolean", default: false },
    force: { type: "boolean", default: false },
    sql: { type: "boolean", default: false },
    ng: { type: "boolean", default: false },
    game: { type: "string", default: "crossword" },
  },
});

if (values.game === "nanpure") {
  const out = values.out === DEFAULT_OUT_DIR ? DEFAULT_NANPURE_OUT : values.out;
  if (values.force) throw new Error("ナンプレの公開済みの問題は変えられません（--force は使えません）");
  if (!values.sql && !values.dry) throw new Error("ナンプレは --sql（SQL を書き出して MCP / SQL Editor で流す）か --dry で使ってください");
  const today = jstDateKey(Date.now());
  const lines: string[] = [];
  for (const p of readNanpureDir(out)) {
    if (values.date && p.date !== values.date) continue;
    if (p.date <= today) continue; // 公開済み
    const errs = validateNanpure(p);
    if (errs.length) throw new Error(`${p.date}: ${errs.join(" / ")}（gen:nanpure で作り直す）`);
    if (values.dry) console.log(`${p.date}: ${LEVEL_NAME[p.level]} 手がかり ${p.grade.givens}`);
    else lines.push(nanpureUpsertSql(p));
  }
  // tsx 経由でパイプに流すと 64 KiB で切れるので、必ずファイルにリダイレクトする（> out.sql）
  if (values.sql) await new Promise<void>((done) => process.stdout.write(lines.join("\n") + "\n", () => done()));
  process.exit(0);
}
if (values.game !== "crossword") throw new Error(`--game は crossword か nanpure: ${values.game}`);

if (values.ng) {
  // NG 語は表記をそろえる処理（fold_name）を SQL だけに置くので、TS 側では素のまま渡す。削除と追加は 1 つの取引で（空になる瞬間を作らない）
  if (!values.sql) throw new Error("--ng は --sql と一緒に使ってください（SQL を書き出して SQL Editor で流す）");
  if (!existsSync(NG_WORDS_FILE)) throw new Error(`${NG_WORDS_FILE} がありません（1 行 1 語、# 以降はコメント）`);
  const words = [
    ...new Set(
      readFileSync(NG_WORDS_FILE, "utf8")
        .split("\n")
        .map((l) => l.replace(/#.*/, "").trim())
        .filter(Boolean),
    ),
  ];
  const arr = `array[${words.map((w) => `'${w.replace(/'/g, "''")}'`).join(", ")}]::text[]`;
  const out = [
    "begin;",
    `delete from ng_words where word <> all (array(select fold_name(w) from unnest(${arr}) w));`,
    `insert into ng_words (word) select distinct fold_name(w) from unnest(${arr}) w where fold_name(w) <> '' on conflict do nothing;`,
    "commit;",
    "select count(*) as ng_words from ng_words;",
  ];
  await new Promise<void>((done) => process.stdout.write(out.join("\n") + "\n", () => done()));
  process.exit(0);
}

const todayKey = jstDateKey(Date.now());
const targetFiles = readdirSync(values.out)
  .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
  .filter((f) => !values.date || f === `${values.date}.json`)
  .sort();

if (values.sql) {
  // 接続せずに SQL を出力。公開済み日付の解答差し替えは DB トリガーが拒否する
  const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const lines: string[] = [];
  for (const f of targetFiles) {
    const p = JSON.parse(readFileSync(join(values.out, f), "utf8")) as GeneratedPuzzle;
    if (p.date <= todayKey && !values.force) continue;
    lines.push(
      `insert into puzzles (puzzle_date, spec, solution, answers, version) values (${lit(p.date)}, ${lit(JSON.stringify(p.spec))}::jsonb, ${lit(p.solution)}, ${lit(JSON.stringify(p.answers))}::jsonb, 1)` +
        ` on conflict (puzzle_date) do update set spec = excluded.spec, solution = excluded.solution, answers = excluded.answers, version = case when puzzles.solution = excluded.solution then puzzles.version else puzzles.version + 1 end;`,
    );
  }
  // 書き終わりを待ってから exit（待たずに進むと下の .env の検査で落ちる）。
  // なお tsx 経由でパイプに流すと 64 KiB で切れるので、必ずファイルにリダイレクトする（> out.sql）
  await new Promise<void>((done) => process.stdout.write(lines.join("\n") + "\n", () => done()));
  process.exit(0);
}

if (existsSync(".env")) process.loadEnvFile(".env");
const url = process.env.PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY を .env に設定してください");
const sb = createClient(url, key, { auth: { persistSession: false } });

const today = todayKey;
const files = targetFiles;
if (files.length === 0) throw new Error("対象ファイルがありません");

let pushed = 0;
for (const f of files) {
  const p = JSON.parse(readFileSync(join(values.out, f), "utf8")) as GeneratedPuzzle;
  if (p.date <= today && !values.force) {
    console.log(`${p.date}: 公開済み日付のためスキップ（--force で対象）`);
    continue;
  }
  const { data: existing, error: e1 } = await sb
    .from("puzzles")
    .select("puzzle_date, solution, version")
    .eq("puzzle_date", p.date)
    .maybeSingle();
  if (e1) throw new Error(`${p.date}: 取得失敗 ${e1.message}`);
  let version = 1;
  if (existing) {
    if (existing.solution === p.solution) {
      // 解答が同じなら spec（カギ修正）だけ更新できる
      version = existing.version;
    } else {
      const { count, error: e2 } = await sb
        .from("solves")
        .select("*", { count: "exact", head: true })
        .eq("puzzle_date", p.date);
      if (e2) throw new Error(`${p.date}: solves 取得失敗 ${e2.message}`);
      if ((count ?? 0) > 0) {
        console.log(`${p.date}: 既に ${count} 件の記録があるため解答の差し替えは拒否`);
        continue;
      }
      version = existing.version + 1;
    }
  }
  const words = Object.values(p.answers).join(" ");
  if (values.dry) {
    console.log(`${p.date}: ${existing ? `更新 (v${version})` : "新規"}  ${words}`);
    continue;
  }
  const { error } = await sb.from("puzzles").upsert(
    { puzzle_date: p.date, spec: p.spec, solution: p.solution, answers: p.answers, version },
    { onConflict: "puzzle_date" },
  );
  if (error) throw new Error(`${p.date}: upsert 失敗 ${error.message}`);
  pushed++;
  console.log(`${p.date}: ${existing ? `更新 (v${version})` : "登録"}  ${p.template}`);
}

const { data: stat } = await sb.from("puzzles").select("puzzle_date").order("puzzle_date", { ascending: false }).limit(1);
const { count } = await sb.from("puzzles").select("*", { count: "exact", head: true });
console.log(`完了: ${pushed} 件${values.dry ? "（dry）" : ""}。DB の問題数 ${count ?? "?"}、最終日 ${stat?.[0]?.puzzle_date ?? "-"}（今日 ${today}）`);
