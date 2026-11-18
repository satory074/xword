// 総当たり（バックトラック）の解答器。答えの数を数える（一意性の確認）・完成盤を作る・答えを求めるのに使う。
// 人の解き方（技法）は logic.ts。こちらは速さだけを考える（候補が最も少ないマスから試す）。
import type { Rng } from "../rng";
import { ALL, bit, CELLS, popcount } from "./board";

interface Search {
  cells: number[];
  /** 行・列・ブロックごとの使用済み数字（ビット） */
  rows: number[];
  cols: number[];
  boxes: number[];
}

function init(cells: readonly number[]): Search | null {
  const s: Search = { cells: [...cells], rows: new Array(9).fill(0), cols: new Array(9).fill(0), boxes: new Array(9).fill(0) };
  for (let i = 0; i < CELLS; i++) {
    const d = cells[i]!;
    if (!d) continue;
    const r = Math.floor(i / 9);
    const c = i % 9;
    const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);
    const m = bit(d);
    if (s.rows[r]! & m || s.cols[c]! & m || s.boxes[b]! & m) return null; // ルール違反の盤面
    s.rows[r]! |= m;
    s.cols[c]! |= m;
    s.boxes[b]! |= m;
  }
  return s;
}

const avail = (s: Search, i: number): number => {
  const r = Math.floor(i / 9);
  const c = i % 9;
  const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);
  return ALL & ~(s.rows[r]! | s.cols[c]! | s.boxes[b]!);
};

/** 候補が最も少ない空きマス。空きが無ければ -1、候補 0 のマスがあれば -2 */
function pick(s: Search): number {
  let best = -1;
  let bestN = 10;
  for (let i = 0; i < CELLS; i++) {
    if (s.cells[i]) continue;
    const n = popcount(avail(s, i));
    if (n === 0) return -2;
    if (n < bestN) {
      best = i;
      bestN = n;
      if (n === 1) break;
    }
  }
  return best;
}

function place(s: Search, i: number, d: number, on: boolean): void {
  const r = Math.floor(i / 9);
  const c = i % 9;
  const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);
  const m = bit(d);
  if (on) {
    s.cells[i] = d;
    s.rows[r]! |= m;
    s.cols[c]! |= m;
    s.boxes[b]! |= m;
  } else {
    s.cells[i] = 0;
    s.rows[r]! &= ~m;
    s.cols[c]! &= ~m;
    s.boxes[b]! &= ~m;
  }
}

/**
 * 答えの数を limit まで数える（2 を渡せば「1 つだけか」が分かる）。ルール違反の盤面は 0。
 * onSolution は見つかった答えを受け取る（最初の答えを取り出すのに使う）
 */
export function countSolutions(cells: readonly number[], limit = 2, onSolution?: (sol: number[]) => void): number {
  const s = init(cells);
  if (!s) return 0;
  let found = 0;
  const rec = (): boolean => {
    const i = pick(s);
    if (i === -2) return false;
    if (i === -1) {
      found++;
      onSolution?.([...s.cells]);
      return found >= limit;
    }
    let m = avail(s, i);
    while (m) {
      const low = m & -m;
      const d = 31 - Math.clz32(low);
      m &= ~low;
      place(s, i, d, true);
      if (rec()) return true;
      place(s, i, d, false);
    }
    return false;
  };
  rec();
  return found;
}

/** 答え（複数あれば最初に見つかったもの）。無ければ null */
export function solveOne(cells: readonly number[]): number[] | null {
  let out: number[] | null = null;
  countSolutions(cells, 1, (sol) => {
    out = sol;
  });
  return out;
}

/** 乱数で完成盤を 1 つ作る（数字を試す順だけ乱数で決める） */
export function randomFull(rng: Rng): number[] {
  const s = init(new Array(CELLS).fill(0))!;
  const rec = (): boolean => {
    const i = pick(s);
    if (i === -1) return true;
    if (i === -2) return false;
    const ds: number[] = [];
    for (let d = 1, m = avail(s, i); d <= 9; d++) if (m & bit(d)) ds.push(d);
    for (let k = ds.length - 1; k > 0; k--) {
      const j = rng.int(0, k);
      [ds[k], ds[j]] = [ds[j]!, ds[k]!];
    }
    for (const d of ds) {
      place(s, i, d, true);
      if (rec()) return true;
      place(s, i, d, false);
    }
    return false;
  };
  if (!rec()) throw new Error("randomFull: 完成盤を作れませんでした");
  return [...s.cells];
}
