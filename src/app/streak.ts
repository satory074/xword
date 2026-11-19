// 連続日数のランキング（ゲームごと。いつも今日の時点）。誰でも見られる。連携中なら自分の行も出す（50 位より下でも）。
// 数えるのは「日ごとのランキングに載った日」だけ（008_streak_ranking.sql）。過去の問題を後から解いた日・端末からの取り込みは
// 数えないので、マイページの連続日数（端末の記録から数える）とは一致しないことがある。ページの注記でそう書く。
import { fmtDateJa } from "../lib/date";
import { readLink } from "../lib/storage";
import type { AppDeps, StreakRanking, StreakRow } from "../lib/types";
import { CROSSWORD, type GameDef } from "./games";
import { JOIN_HTML, loadWithCode, rankTabs } from "./ranking";
import type { BootFn } from "./real";
import { esc, link } from "./ui";

export const streakBoot =
  (game: GameDef): BootFn =>
  async (root: HTMLElement, deps: AppDeps): Promise<void> => {
    root.innerHTML = `<div class="ranking"><h1>${game.label}のランキング</h1>${rankTabs(game.key, "streak")}<p class="muted">読み込み中…</p></div>`;
    const r = await loadWithCode(deps, (code) => deps.api.getStreakRanking(game.key, code));
    root.innerHTML = pageHtml(game, r, readLink(deps.storage) !== null);
  };

export const boot = streakBoot(CROSSWORD);

function rowHtml(x: StreakRow, isMe: boolean): string {
  // 自分の行は色だけで区別しない（「あなた」と書く）。「今日」は済／まだを文字で書く
  return `<tr${isMe ? ` class="is-me" data-role="me-row"` : ""}>
    <td class="tnum rank-pos">${x.rank}</td>
    <td class="rank-name-cell">${esc(x.name)}${isMe ? `<span class="rank-you">（あなた）</span>` : ""}</td>
    <td class="tnum">${x.current} 日</td>
    <td class="tnum">${x.best} 日</td>
    <td>${x.todayDone ? "済" : `<span class="muted">まだ</span>`}</td>
  </tr>`;
}

function meHtml(r: StreakRanking, linked: boolean): string {
  const me = r.me;
  if (!linked || !me) return JOIN_HTML;
  const keep = me.todayDone ? "" : `<span class="muted">今日の問題を、連携した端末で開いて解くと続きます。</span>`;
  if (!me.name) {
    const now = me.current > 0 ? `いまの連続は <b class="tnum">${me.current} 日</b>です。` : "";
    return `<p class="muted">${now}マイページで名前を付けると、ランキングに載ります（<a href="${link("mypage")}">名前を付ける</a>）。</p>`;
  }
  if (me.rank !== null) {
    return `<p class="rank-me-line"><b>${esc(me.name)}</b> さんは <b class="tnum">${me.current} 日連続</b>（${r.total} 人中 ${me.rank} 位）です。${keep}</p>`;
  }
  if (me.current === 0) {
    const best = me.best > 0 ? `（最長 ${me.best} 日）` : "";
    return `<p class="muted"><b>${esc(me.name)}</b> さんの連続は、いまは途切れています${best}。今日の問題を連携した端末で開いて解くと、1 日目から数えます。</p>`;
  }
  return `<p class="muted"><b>${esc(me.name)}</b> さんは、いまこのランキングに載っていません。</p>`;
}

function pageHtml(game: GameDef, r: StreakRanking, linked: boolean): string {
  const me = r.me;
  const myPos = me?.rank !== null && me?.rank !== undefined ? me.pos : null;
  const rows = r.rows.map((x, i) => rowHtml(x, myPos === i + 1)).join("");
  // 50 件より後ろの自分は、区切りの後に出す
  const below =
    me && me.rank !== null && myPos !== null && myPos > r.rows.length
      ? `<tr class="rank-gap"><td colspan="5"><span class="visually-hidden">中略</span><span aria-hidden="true">⋯</span></td></tr>${rowHtml(
          { rank: me.rank, name: me.name ?? "", current: me.current, best: me.best, todayDone: me.todayDone },
          true,
        )}`
      : "";
  const table =
    r.total === 0
      ? `<p class="rank-empty card pad" data-role="rank-empty">まだ誰も載っていません。</p>`
      : `<div class="rank-scroll"><table class="rank-table">
      <caption class="visually-hidden">連続日数のランキング（${r.total} 人）</caption>
      <thead><tr><th scope="col">順位</th><th scope="col">名前</th><th scope="col">連続</th><th scope="col">最長</th><th scope="col">今日</th></tr></thead>
      <tbody>${rows}${below}</tbody>
    </table></div>`;
  return `<div class="ranking">
    <h1>${game.label}のランキング</h1>
    ${rankTabs(game.key, "streak")}
    <p class="rank-date">${esc(fmtDateJa(r.today))}の時点<span class="muted tnum">${r.total} 人</span></p>
    ${meHtml(r, linked)}
    ${table}
    <ul class="transfer-notes rank-notes">
      <li>並び順: 今続いている日数が長い順。同じ日数なら同じ順位です。</li>
      <li>数えるのは、その日のうちに連携した端末で問題を開いて解き、日ごとのランキングに載った日だけです。過去の問題を後から解いた日は数えないので、マイページの連続日数と違うことがあります。</li>
      <li>今日がまだでも、昨日まで続いていれば数えます（「今日」の欄が「まだ」）。ヒントを使っても途切れません。</li>
      <li>載るのは、マイページで名前を付けた人だけです。不自然な記録は外すことがあります。</li>
    </ul>
  </div>`;
}
