// 過去の問題一覧（ゲームごと）。公開済みの日付を月ごとに並べ、自分の記録（完答・途中・未挑戦）を記号と文字で添える。
import { fmtDateJa, fmtDuration, diffDays } from "../lib/date";
import { readResults } from "../lib/storage";
import type { AppDeps, LocalResult } from "../lib/types";
import { CROSSWORD, type GameDef } from "./games";
import type { BootFn } from "./real";
import { puzzleHref } from "./routes";
import { syncOnBoot } from "./sync";
import { esc, hanamaruSvg } from "./ui";

/** 管理者の端末だけに在庫警告を出す（localStorage に xword:admin=1 を手で入れる）。一般の閲覧者には見せない */
const ADMIN_KEY = "xword:admin";

function statusHtml(r: LocalResult | undefined): string {
  if (r?.solved) {
    const hint = r.reveals > 0 ? `・ヒント ${r.reveals}` : "";
    return `<span class="archive-status is-solved">${hanamaruSvg("hanamaru-mark")}完答${hint}<span class="tnum archive-time">${fmtDuration(r.durationSec)}</span></span>`;
  }
  if (r) return `<span class="archive-status is-partial"><span aria-hidden="true">◐</span> 途中 <span class="tnum">${r.correctCells}/${r.totalCells}</span></span>`;
  return `<span class="archive-status">未挑戦</span>`;
}

export const archiveBoot =
  (game: GameDef): BootFn =>
  async (root: HTMLElement, deps: AppDeps): Promise<void> => {
  await syncOnBoot(deps, [game.key]);
  const title = `${game.label}の過去の問題`;
  root.innerHTML = `<h1>${title}</h1><p class="muted">読み込み中…</p>`;
  const list = await game.listDates(deps);
  const results = readResults(deps.storage, game.resultsKey);

  // 月ごとにまとめる（並びはサーバーの返した順のまま）
  const months = new Map<string, string[]>();
  for (const d of list.dates) {
    const m = d.slice(0, 7);
    months.set(m, [...(months.get(m) ?? []), d]);
  }
  const sections = [...months.entries()]
    .map(([m, dates]) => {
      const [y, mo] = m.split("-").map(Number);
      const rows = dates
        .map((d) => {
          const label = fmtDateJa(d).replace(/^\d+年/, "");
          const today = d === list.today ? `<span class="archive-today">今日</span>` : "";
          const tag = game.dateTag(list.levels, d);
          return `<li><a href="${puzzleHref(game.key, d)}">${esc(label)}</a>${tag ? `<span class="archive-tag">${esc(tag)}</span>` : ""}${today}${statusHtml(results[d])}</li>`;
        })
        .join("");
      // list-style: none の ul は Safari がリストとして読まないので role="list" を付ける
      return `<section class="archive-month"><h2>${y}年${mo}月</h2><ul class="archive-list" role="list">${rows}</ul></section>`;
    })
    .join("");

  const remaining = list.latest ? diffDays(list.today, list.latest) : -1;
  const stock =
    deps.storage.get(ADMIN_KEY) === "1" && remaining < 7
      ? `<p class="muted">※ 問題の在庫が残り ${Math.max(remaining, 0)} 日分です（${game.key === "nanpure" ? "gen:nanpure" : "gen"} → push で補充）</p>`
      : "";
  root.innerHTML = `<div class="archive"><h1>${title}</h1>
    ${sections || `<p class="muted">まだ問題がありません。</p>`}${stock}</div>`;
  };

export const boot = archiveBoot(CROSSWORD);
