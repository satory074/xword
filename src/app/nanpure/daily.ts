// 毎日のナンプレのページ（今日 / ?d=YYYY-MM-DD）。解答はサーバーにしかない（手がかりと段階だけ受け取る）。
import { fmtDateJa, isDateKey, jstDateKey } from "../../lib/date";
import { CELLS, parseBoard } from "../../lib/nanpure/board";
import type { Level } from "../../lib/nanpure/level";
import { readNanpureProgress } from "../../lib/nanpure/storage";
import { NANPURE_RESULTS_KEY, readResults } from "../../lib/storage";
import type { AppDeps, Link, NanpurePublic } from "../../lib/types";
import { archiveHref } from "../routes";
import { syncOnBoot } from "../sync";
import { esc, notify } from "../ui";
import { NanpureView, skeletonHtml, type NanpureState } from "./play";

export async function boot(root: HTMLElement, deps: AppDeps): Promise<void> {
  const bookLink = await syncOnBoot(deps, ["nanpure"]);
  const param = new URLSearchParams(window.location.search).get("d");
  const requested = param && isDateKey(param) ? param : null;
  root.innerHTML = skeletonHtml();
  const res = await deps.api.nanpure.get(requested);
  if (!res.puzzle) {
    root.innerHTML = `<div class="card pad"><p>${esc(fmtDateJa(res.date))}のナンプレは${requested ? "ありません" : "準備中です"}。</p>
      <p class="muted"><a href="${archiveHref("nanpure")}">過去の問題</a>から選べます。</p></div>`;
    return;
  }
  const state = initDaily(res.date, requested === null, res.puzzle, bookLink, deps);
  const view = new NanpureView(root, state, deps);
  view.render();
  // ランキングの時計は「今日の問題をコード付きで最初に開いた時刻」から。今日かどうかの最終判断はサーバー
  if (state.link && !state.solved && (state.isToday || state.date === jstDateKey(deps.now()))) view.openForRanking();
  if (state.isToday) watchForNewPuzzle(deps, state.date);
}

/** 完答済み（端末か同期済みのサーバー記録）→ 途中保存 → 別端末の未完答の記録、の順に盤面を戻す */
export function initDaily(date: string, isToday: boolean, puzzle: NanpurePublic, link: Link | null, deps: AppDeps): NanpureState {
  const givens = parseBoard(puzzle.givens);
  const firstEmpty = givens.findIndex((d) => d === 0);
  const state: NanpureState = {
    mode: "daily",
    date,
    isToday,
    level: (puzzle.level as Level) || null,
    givens,
    cells: [...givens],
    notes: new Array<number>(CELLS).fill(0),
    revealed: new Set(),
    mask: null,
    cursor: firstEmpty < 0 ? 0 : firstEmpty,
    elapsedSec: 0,
    checks: 0,
    reveals: 0,
    solved: false,
    solvedAt: null,
    link,
    inputPhase: false,
  };
  // 手がかりのマスが手がかりと同じ盤面だけ使う（作り直した問題の古い記録は捨てる）
  const fits = (cells: string) => /^[0-9]{81}$/.test(cells) && givens.every((g, i) => g === 0 || cells.charCodeAt(i) - 48 === g);
  const result = readResults(deps.storage, NANPURE_RESULTS_KEY)[date];
  if (result?.solved && fits(result.cells)) {
    state.cells = parseBoard(result.cells);
    state.solved = true;
    state.solvedAt = result.solvedAt;
    state.checks = result.checks;
    state.reveals = result.reveals;
    state.elapsedSec = result.durationSec;
    state.mask = givens.map((g) => (g ? "g" : "1"));
    return state;
  }
  const progress = readNanpureProgress(deps.storage, date);
  if (progress && fits(progress.cells)) {
    state.cells = parseBoard(progress.cells);
    state.notes = progress.notes;
    state.elapsedSec = progress.elapsedSec;
    state.checks = progress.checks;
    state.reveals = progress.reveals;
    state.revealed = new Set(progress.revealed.filter((i) => state.cells[i]! > 0 && givens[i] === 0));
  } else if (result && fits(result.cells)) {
    state.cells = parseBoard(result.cells);
    state.checks = result.checks;
    state.reveals = result.reveals;
    state.elapsedSec = result.durationSec;
  }
  return state;
}

/** 日付が変わっていたら知らせる（JST 0:00 の切り替わりをサーバーに聞く） */
function watchForNewPuzzle(deps: AppDeps, currentDate: string): void {
  let checking = false;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || checking) return;
    checking = true;
    deps.api.nanpure
      .get(null)
      .then((r) => {
        const a = document.querySelector<HTMLElement>('[data-role="new-puzzle"]');
        if (r.date !== currentDate && r.puzzle && a?.hidden) {
          a.hidden = false;
          notify(`新しい問題（${fmtDateJa(r.date)}）が出ました`);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        checking = false;
      });
  });
}
