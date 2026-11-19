// ランキング（ゲームごと・日ごと。?d=YYYY-MM-DD、無ければ今日）。誰でも見られる。連携中なら自分の行も出す（50 位より下でも）。
// タイムはサーバーが測ったもの（その日に問題を最初に開いた時刻から完成まで。一時停止しても止まらない）。
// 端末の記録は表示しないので、起動時の同期（syncOnBoot）はしない。連続日数のランキングは別ページ（streak.ts）で、上のタブで行き来する。
import { addDays, fmtDateJa, fmtJstClock, fmtRankTime, isDateKey } from "../lib/date";
import { errorKey } from "../lib/errors";
import { clearLink, readLink } from "../lib/storage";
import type { AppDeps, Ranking, RankingRow } from "../lib/types";
import { CROSSWORD, type GameDef } from "./games";
import type { BootFn } from "./real";
import { BAD_CODE_NOTICE } from "./sync";
import { puzzleHref, rankingHref, streakHref, type GameKey } from "./routes";
import { esc, link, notify } from "./ui";

/**
 * 連携中ならコード付きで読む（自分の行が返る）。BAD_CODE（別の端末で作り直された・削除された）なら
 * 連携だけ外して、コードなしで読み直す（端末の記録は消さない）
 */
export async function loadWithCode<T>(deps: AppDeps, fetch: (code: string | null) => Promise<T>): Promise<T> {
  const bookLink = readLink(deps.storage);
  try {
    return await fetch(bookLink?.code ?? null);
  } catch (e) {
    if (!bookLink || errorKey(e) !== "BAD_CODE") throw e;
    clearLink(deps.storage);
    notify(BAD_CODE_NOTICE, { error: true });
    return await fetch(null);
  }
}

/** 日ごと / 連続日数 の切り替え（ページは別。今いる方に aria-current） */
export function rankTabs(game: GameKey, active: "daily" | "streak"): string {
  const tab = (key: "daily" | "streak", href: string, label: string) =>
    `<a href="${href}"${key === active ? ` aria-current="page"` : ""}>${label}</a>`;
  return `<nav class="rank-tabs" aria-label="ランキングの種類">${tab("daily", rankingHref(game), "日ごと")}${tab("streak", streakHref(game), "連続日数")}</nav>`;
}

/** 名前を付けていない・未連携の人への案内（日ごと・連続日数で共通） */
export const JOIN_HTML = `<p class="muted">マイページで引き継ぎコードを発行して名前を付けると、ランキングに載ります（<a href="${link("mypage")}">マイページへ</a>）。</p>`;

export const rankingBoot =
  (game: GameDef): BootFn =>
  async (root: HTMLElement, deps: AppDeps): Promise<void> => {
    const param = new URLSearchParams(window.location.search).get("d");
    const date = param && isDateKey(param) ? param : null;
    root.innerHTML = `<div class="ranking"><h1>${game.label}のランキング</h1>${rankTabs(game.key, "daily")}<p class="muted">読み込み中…</p></div>`;
    const r = await loadWithCode(deps, (code) => game.ranking(deps, date, code));
    root.innerHTML = pageHtml(game, r, readLink(deps.storage) !== null);
  };

export const boot = rankingBoot(CROSSWORD);

function rowHtml(x: RankingRow, isMe: boolean): string {
  // 自分の行は色だけで区別しない（「あなた」と書く）
  return `<tr${isMe ? ` class="is-me" data-role="me-row"` : ""}>
    <td class="tnum rank-pos">${x.rank}</td>
    <td class="rank-name-cell">${esc(x.name)}${isMe ? `<span class="rank-you">（あなた）</span>` : ""}</td>
    <td class="tnum">${fmtRankTime(x.sec)}</td>
    <td class="tnum">${x.reveals}</td>
    <td class="tnum">${x.checks}</td>
    <td class="tnum">${fmtJstClock(x.solvedAt)}</td>
  </tr>`;
}

function meHtml(r: Ranking, linked: boolean): string {
  const me = r.me;
  if (!linked || !me) return JOIN_HTML;
  if (!me.name) return `<p class="muted">マイページで名前を付けると、ランキングに載ります（<a href="${link("mypage")}">名前を付ける</a>）。</p>`;
  if (me.entry) return `<p class="rank-me-line"><b>${esc(me.name)}</b> さんは <b class="tnum">${r.total} 人中 ${me.entry.rank} 位</b>です。</p>`;
  if (r.date === r.today) return `<p class="muted"><b>${esc(me.name)}</b> さんは今日のランキングにはまだ載っていません（連携した端末で今日の問題を開いて解くと載ります）。</p>`;
  return `<p class="muted"><b>${esc(me.name)}</b> さんはこの日のランキングに載っていません（その日のうちに、連携した端末で問題を開いてから解いた記録だけが載ります）。</p>`;
}

function pageHtml(game: GameDef, r: Ranking, linked: boolean): string {
  const isToday = r.date === r.today;
  const href = (d: string) => rankingHref(game.key, d);
  const nav = [
    `<a href="${href(addDays(r.date, -1))}">‹ 前の日</a>`,
    r.date < r.today ? `<a href="${href(addDays(r.date, 1))}">次の日 ›</a>` : "",
    isToday ? "" : `<a href="${rankingHref(game.key)}">今日のランキング</a>`,
    `<a href="${puzzleHref(game.key, isToday ? null : r.date)}">この日の問題</a>`,
  ]
    .filter(Boolean)
    .join("");
  const meEntry = r.me?.entry ?? null;
  const rows = r.rows.map((x) => rowHtml(x, meEntry !== null && x.rank === meEntry.rank)).join("");
  // 50 位より下の自分は、区切りの後に出す
  const below =
    meEntry && !r.rows.some((x) => x.rank === meEntry.rank)
      ? `<tr class="rank-gap"><td colspan="6"><span class="visually-hidden">中略</span><span aria-hidden="true">⋯</span></td></tr>${rowHtml(meEntry, true)}`
      : "";
  const table =
    r.total === 0
      ? `<p class="rank-empty card pad" data-role="rank-empty">まだ誰も載っていません。</p>`
      : `<div class="rank-scroll"><table class="rank-table">
      <caption class="visually-hidden">${esc(fmtDateJa(r.date))}のランキング（${r.total} 人）</caption>
      <thead><tr><th scope="col">順位</th><th scope="col">名前</th><th scope="col">タイム</th><th scope="col">ヒント</th><th scope="col">答え合わせ</th><th scope="col">完成</th></tr></thead>
      <tbody>${rows}${below}</tbody>
    </table></div>`;
  return `<div class="ranking">
    <h1>${game.label}のランキング</h1>
    ${rankTabs(game.key, "daily")}
    <p class="rank-date">${esc(fmtDateJa(r.date))}${isToday ? `<span class="archive-today">今日</span>` : ""}<span class="muted tnum">${r.total} 人</span></p>
    <nav class="rank-nav" aria-label="日付">${nav}</nav>
    ${meHtml(r, linked)}
    ${table}
    <ul class="transfer-notes rank-notes">
      <li>並び順: ヒントが少ない → 答え合わせが少ない → タイムが短い → 先に完成。</li>
      <li>タイムは、その日に問題を最初に開いた時刻から完成までをサーバーが測ったものです。一時停止しても止まりません。30 秒未満の記録は載せません。</li>
      <li>載るのは、マイページで名前を付けた人が、その日のうちに解いた記録だけです。不自然な記録は外すことがあります。</li>
    </ul>
  </div>`;
}
