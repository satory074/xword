// 紙のナンプレ（新聞や本の問題を入れて、同じ補助機能で解く）。答えはどこにも無いので、答え合わせ・ヒントは無い。
// 端末に 1 問だけ保存し、記録・同期・ランキングの対象にしない（サーバーを呼ばない）。
import { CELLS, parseBoard } from "../../lib/nanpure/board";
import { readPaper, type PaperState } from "../../lib/nanpure/storage";
import type { AppDeps } from "../../lib/types";
import { blankPaperState, NanpureView, type NanpureState } from "./play";

export function boot(root: HTMLElement, deps: AppDeps): void {
  const saved = readPaper(deps.storage);
  const view = new NanpureView(root, saved ? fromSaved(saved) : blankPaperState(), deps);
  view.render();
}

function fromSaved(p: PaperState): NanpureState {
  const s = blankPaperState();
  const givens = parseBoard(p.givens);
  const cells = parseBoard(p.cells);
  s.inputPhase = p.phase === "input";
  // 手がかりを入れている間は、盤面の数字がそのまま手がかり
  s.givens = s.inputPhase ? [...cells] : givens;
  s.cells = s.inputPhase ? [...cells] : cells.map((d, i) => givens[i] || d);
  s.notes = p.notes.length === CELLS ? p.notes : s.notes;
  s.elapsedSec = p.elapsedSec;
  s.solved = p.phase === "done";
  const firstEmpty = s.cells.findIndex((d) => d === 0);
  s.cursor = firstEmpty < 0 ? 0 : firstEmpty;
  return s;
}
