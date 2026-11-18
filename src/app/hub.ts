// 入口（/xword/）: 今日の問題をゲームごとのカードで並べる（状態・連続日数・ナンプレは段階名）。
// 古い URL（クロスワードが入口にあった頃に共有された /xword/?d=…）はクロスワードの盤面へ転送する。
// 状態は端末の記録（localStorage）から出す。サーバーに聞くのは同期だけ。
import { fmtDateJa, fmtDuration, jstDateKey } from "../lib/date";
import { BLACK, EMPTY } from "../lib/grid";
import { legacyTarget } from "../lib/routes";
import { computeStats } from "../lib/stats";
import { readProgress, readResults } from "../lib/storage";
import type { AppDeps, LocalResult } from "../lib/types";
import { archiveHref, puzzleHref, rankingHref, type GameKey } from "./routes";
import { syncOnBoot } from "./sync";
import { esc, link } from "./ui";

/** カード 1 枚分。状態は今日の分だけ */
export interface HubCard {
  game: GameKey;
  title: string;
  /** 見出しの横の小さい説明（ナンプレは段階名） */
  sub: string;
  result: LocalResult | null;
  /** 今日の盤面に何か書いてある（未完答） */
  started: boolean;
  streak: number;
}

export async function boot(root: HTMLElement, deps: AppDeps): Promise<void> {
  const target = legacyTarget(window.location.search, window.location.hash);
  if (target) {
    window.location.replace(link(target));
    return;
  }
  await syncOnBoot(deps);
  const today = jstDateKey(deps.now());
  root.innerHTML = hubHtml(today, [crosswordCard(deps, today)]);
}

function crosswordCard(deps: AppDeps, today: string): HubCard {
  const results = readResults(deps.storage);
  const progress = readProgress(deps.storage, today);
  return {
    game: "crossword",
    title: "クロスワード",
    sub: "7×7 のカタカナ",
    result: results[today] ?? null,
    started: !!progress && Array.from(progress.cells).some((ch) => ch !== BLACK && ch !== EMPTY),
    streak: streakOf(results, today),
  };
}

export function streakOf(results: Record<string, LocalResult>, today: string): number {
  return computeStats(
    Object.entries(results).map(([date, r]) => ({ date, solved: r.solved, reveals: r.reveals })),
    today,
  ).currentStreak;
}

function statusHtml(c: HubCard): { line: string; action: string } {
  const r = c.result;
  if (r?.solved) {
    const hint = r.reveals > 0 ? `・ヒント ${r.reveals}` : "";
    return {
      line: `<span class="archive-status is-solved"><span aria-hidden="true">✓</span> 完答${hint}<span class="tnum archive-time">${fmtDuration(r.durationSec)}</span></span>`,
      action: "結果を見る",
    };
  }
  if (r || c.started) return { line: `<span class="archive-status is-partial"><span aria-hidden="true">◐</span> 途中</span>`, action: "続きを解く" };
  return { line: `<span class="archive-status">未挑戦</span>`, action: "解く" };
}

function cardHtml(c: HubCard): string {
  const st = statusHtml(c);
  const id = `hub-${c.game}`;
  return `<section class="card pad hub-card" data-game="${c.game}" aria-labelledby="${id}">
    <h2 id="${id}" class="hub-title">${esc(c.title)}<span class="hub-sub">${esc(c.sub)}</span></h2>
    <p class="hub-status" data-role="hub-status">${st.line}</p>
    <p class="hub-streak muted">連続 <b class="tnum">${c.streak}</b> 日</p>
    <div class="play-actions">
      <a class="btn btn-primary" href="${puzzleHref(c.game)}">${st.action}</a>
    </div>
    <p class="hub-links"><a href="${archiveHref(c.game)}">過去の問題</a><a href="${rankingHref(c.game)}">ランキング</a></p>
  </section>`;
}

export function hubHtml(today: string, cards: HubCard[], extra = ""): string {
  return `<div class="hub">
    <h1>今日の問題<span class="hub-date muted">${esc(fmtDateJa(today))}</span></h1>
    <div class="hub-cards">${cards.map(cardHtml).join("")}</div>
    ${extra}
    <p class="muted hub-note">毎日 0 時（日本時間）に新しい問題が出ます。記録はゲームごとです。<a href="${link("mypage")}">マイページ</a>で端末を引き継げます。</p>
  </div>`;
}
