// 入口（/xword/）: 今日の問題をゲームごとに並べる。主役は「今日の盤面の小さな絵」で、
// 黒マス・手がかりは活字、自分が入れた文字は手書きの書体で描き、完答なら花丸を重ねる（状態・連続日数・ナンプレは段階名も文字で出す）。
// 古い URL（クロスワードが入口にあった頃に共有された /xword/?d=…）はクロスワードの盤面へ転送する。
// 状態は端末の記録（localStorage）から出す。サーバーに聞くのは同期と、絵のための今日の問題（解答は含まない）だけ。
import { fmtDateJa, fmtDuration, jstDateKey } from "../lib/date";
import { BLACK, CELLS, EMPTY } from "../lib/grid";
import { LEVEL_NAME, levelForDate, type Level } from "../lib/nanpure/level";
import { readNanpureProgress } from "../lib/nanpure/storage";
import { legacyTarget } from "../lib/routes";
import { computeStats } from "../lib/stats";
import { NANPURE_RESULTS_KEY, readProgress, readResults } from "../lib/storage";
import type { AppDeps, LocalResult } from "../lib/types";
import { archiveHref, puzzleHref, rankingHref, type GameKey } from "./routes";
import { syncOnBoot } from "./sync";
import { esc, hanamaruSvg, link } from "./ui";

/** 小さな盤面の 1 マス。given: 活字（ナンプレの手がかり）/ hand: 自分が入れた文字 */
export interface ThumbCell {
  black?: boolean;
  given?: string;
  hand?: string;
}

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
  /** 盤面の絵（行優先。クロスワード 49 / ナンプレ 81）。問題も途中保存も読めなければ空白のマスだけ */
  thumb: ThumbCell[];
}

export async function boot(root: HTMLElement, deps: AppDeps): Promise<void> {
  const target = legacyTarget(window.location.search, window.location.hash);
  if (target) {
    window.location.replace(link(target));
    return;
  }
  await syncOnBoot(deps, ["crossword", "nanpure"]);
  const today = jstDateKey(deps.now());
  const cards = await Promise.all([crosswordCard(deps, today), nanpureCard(deps, today)]);
  root.innerHTML = hubHtml(today, cards, paperLinkHtml());
}

async function nanpureCard(deps: AppDeps, today: string): Promise<HubCard> {
  const results = readResults(deps.storage, NANPURE_RESULTS_KEY);
  const progress = readNanpureProgress(deps.storage, today);
  // 段階と手がかりはサーバーの問題から（読めなければ段階は曜日の決まりから）
  let level: Level = levelForDate(today);
  let givens: string | null = null;
  try {
    const r = await deps.api.nanpure.get(null);
    if (r.puzzle) {
      level = r.puzzle.level as Level;
      givens = r.puzzle.givens;
    }
  } catch {
    // 段階と絵だけなので、失敗しても入口は出す
  }
  // 途中保存は開いて 10 秒たつと手がかりだけでも書かれるので、手がかりと違う数字かメモがあるときだけ「途中」
  const started = !!progress && (progress.notes.some(Boolean) || givens === null || progress.cells !== givens);
  const result = results[today] ?? null;
  return {
    game: "nanpure",
    title: "ナンプレ",
    sub: `9×9・${LEVEL_NAME[level] ?? ""}`,
    result,
    started,
    streak: streakOf(results, today),
    thumb: nanpureThumb(givens, result?.solved ? result.cells : (progress?.cells ?? null)),
  };
}

function paperLinkHtml(): string {
  return `<p class="hub-paper"><a href="${link("nanpure/paper")}">紙のナンプレを入れて解く</a><span class="muted">新聞や本の問題を入れると、メモやルール違反の表示を使って解けます</span></p>`;
}

async function crosswordCard(deps: AppDeps, today: string): Promise<HubCard> {
  const results = readResults(deps.storage);
  const progress = readProgress(deps.storage, today);
  const result = results[today] ?? null;
  // 黒マスの配置は今日の問題から。途中保存か結果があればそれだけで描ける（黒マスも入っている）ので聞かない
  const written = result?.cells ?? progress?.cells ?? null;
  let grid: string[] | null = null;
  if (!written) {
    try {
      grid = (await deps.api.getPuzzle(null)).puzzle?.grid ?? null;
    } catch {
      // 絵だけなので、失敗しても空白のマスで出す
    }
  }
  return {
    game: "crossword",
    title: "クロスワード",
    sub: "7×7 のカタカナ",
    result,
    started: !!progress && Array.from(progress.cells).some((ch) => ch !== BLACK && ch !== EMPTY),
    streak: streakOf(results, today),
    thumb: crosswordThumb(written, grid),
  };
}

/** written: 49 文字（'#' 黒 / '_' 空欄 / カナ）。無ければ問題の grid（'#' / '.'）から黒マスだけ */
export function crosswordThumb(written: string | null, grid: string[] | null): ThumbCell[] {
  if (written && written.length === CELLS) {
    return Array.from(written, (ch) => (ch === BLACK ? { black: true } : ch === EMPTY ? {} : { hand: ch }));
  }
  const flat = grid?.join("") ?? "";
  return Array.from({ length: CELLS }, (_, i) => (flat[i] === BLACK ? { black: true } : {}));
}

/** givens / cells: 81 文字（'0' が空欄）。手がかりと同じ数字は活字、それ以外は手書き */
export function nanpureThumb(givens: string | null, cells: string | null): ThumbCell[] {
  return Array.from({ length: 81 }, (_, i) => {
    const g = givens?.[i];
    if (g && g !== "0") return { given: g };
    const c = cells?.length === 81 ? cells[i] : undefined;
    return c && c !== "0" ? { hand: c } : {};
  });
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
      line: `<span class="archive-status is-solved">完答${hint}<span class="tnum archive-time">${fmtDuration(r.durationSec)}</span></span>`,
      action: "結果を見る",
    };
  }
  if (r || c.started) return { line: `<span class="archive-status is-partial">途中</span>`, action: "続きを解く" };
  return { line: `<span class="archive-status">未挑戦</span>`, action: "解く" };
}

function thumbHtml(c: HubCard): string {
  const size = c.game === "nanpure" ? 9 : 7;
  const cells = c.thumb
    .map((t, i) => {
      // ナンプレは 3×3 のブロックの境目に太線（クラスで付ける）
      const box = size === 9 ? `${i % 9 === 2 || i % 9 === 5 ? " bx-r" : ""}${Math.floor(i / 9) === 2 || Math.floor(i / 9) === 5 ? " bx-b" : ""}` : "";
      if (t.black) return `<span class="mg-c is-black"></span>`;
      if (t.given) return `<span class="mg-c is-given${box}">${esc(t.given)}</span>`;
      if (t.hand) return `<span class="mg-c is-hand${box}">${esc(t.hand)}</span>`;
      return `<span class="mg-c${box}"></span>`;
    })
    .join("");
  return `<div class="hub-thumb mg-${size}" aria-hidden="true"><div class="mg">${cells}</div>${c.result?.solved ? hanamaruSvg("hanamaru-stamp") : ""}</div>`;
}

function cardHtml(c: HubCard): string {
  const st = statusHtml(c);
  const id = `hub-${c.game}`;
  return `<section class="hub-card" data-game="${c.game}" aria-labelledby="${id}">
    ${thumbHtml(c)}
    <div class="hub-body">
      <h2 id="${id}" class="hub-title">${esc(c.title)}<span class="hub-sub">${esc(c.sub)}</span></h2>
      <p class="hub-status" data-role="hub-status">${st.line}</p>
      <p class="hub-streak">連続 <b class="tnum">${c.streak}</b> 日</p>
      <div class="hub-actions">
        <a class="btn btn-primary" href="${puzzleHref(c.game)}">${st.action}</a>
      </div>
      <p class="hub-links"><a href="${archiveHref(c.game)}">過去の問題</a><a href="${rankingHref(c.game)}">ランキング</a></p>
    </div>
  </section>`;
}

export function hubHtml(today: string, cards: HubCard[], extra = ""): string {
  return `<div class="hub">
    <h1 class="hub-head">${esc(fmtDateJa(today).replace(/^\d+年/, ""))}の問題</h1>
    <div class="hub-cards">${cards.map(cardHtml).join("")}</div>
    ${extra}
    <p class="muted hub-note">毎日 0 時（日本時間）に新しい問題が出ます。記録はゲームごとです。<a href="${link("mypage")}">マイページ</a>で端末を引き継げます。</p>
  </div>`;
}
