// ナンプレの生成結果の置き場と、登録 SQL。
// 置き場はクロスワードの out/ と分ける（history・preview・push・bankstats が out/ の日付 JSON を全部クロスワードとして読むため）。
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PRIVATE_DIR } from "../gen/bankio";
import type { NanpurePuzzle } from "./generate";

export const DEFAULT_NANPURE_OUT = join(PRIVATE_DIR, "nanpure", "out");

const DATED = /^\d{4}-\d{2}-\d{2}\.json$/;

export function readNanpureDir(dir: string): NanpurePuzzle[] {
  return readdirSync(dir)
    .filter((f) => DATED.test(f))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as NanpurePuzzle);
}

const lit = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/**
 * 1 日分の upsert。公開済み（JST 今日以前）の行は DB のトリガーが変更も削除も拒否するので、呼ぶ側で未来日だけに絞る。
 * 未来日は solves を持てない（nanpure_check が未来日を拒否する）ので、作り直しても記録とは食い違わない
 */
export function nanpureUpsertSql(p: Pick<NanpurePuzzle, "date" | "givens" | "level" | "solution">): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.date) || !/^[0-9]{81}$/.test(p.givens) || !/^[1-9]{81}$/.test(p.solution) || ![1, 2, 3, 4].includes(p.level)) {
    throw new Error(`${p.date}: 形式が不正`);
  }
  return (
    `insert into nanpure_puzzles (puzzle_date, givens, level, solution) values (${lit(p.date)}, ${lit(p.givens)}, ${p.level}, ${lit(p.solution)})` +
    ` on conflict (puzzle_date) do update set givens = excluded.givens, level = excluded.level, solution = excluded.solution;`
  );
}
