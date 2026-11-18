// ナンプレの盤面（純ロジック。DOM・supabase 禁止）。
// 盤面は 81 文字の行優先の文字列（'0' = 空、'1'〜'9'）。計算中は number[]（0〜9）で持つ。
// 候補はビットマスク（ビット d が立っていれば数字 d が入りうる。ビット 0 は使わない）。

export const N = 9;
export const CELLS = 81;
export const ALL = 0b1111111110; // 1〜9

export const rowOf = (i: number): number => Math.floor(i / N);
export const colOf = (i: number): number => i % N;
export const boxOf = (i: number): number => Math.floor(rowOf(i) / 3) * 3 + Math.floor(colOf(i) / 3);
export const cellAt = (r: number, c: number): number => r * N + c;

/** 27 の範囲（unit）。0〜8 が行、9〜17 が列、18〜26 がブロック */
export const UNITS: readonly (readonly number[])[] = (() => {
  const u: number[][] = [];
  for (let r = 0; r < N; r++) u.push(Array.from({ length: N }, (_, c) => cellAt(r, c)));
  for (let c = 0; c < N; c++) u.push(Array.from({ length: N }, (_, r) => cellAt(r, c)));
  for (let b = 0; b < N; b++) {
    const r0 = Math.floor(b / 3) * 3;
    const c0 = (b % 3) * 3;
    u.push(Array.from({ length: N }, (_, k) => cellAt(r0 + Math.floor(k / 3), c0 + (k % 3))));
  }
  return u;
})();

export const rowUnit = (i: number): number => rowOf(i);
export const colUnit = (i: number): number => N + colOf(i);
export const boxUnit = (i: number): number => 2 * N + boxOf(i);
/** マスが属する 3 つの範囲 */
export const unitsOf = (i: number): [number, number, number] => [rowUnit(i), colUnit(i), boxUnit(i)];

/** 同じ行・列・ブロックのほかの 20 マス */
export const PEERS: readonly (readonly number[])[] = Array.from({ length: CELLS }, (_, i) => {
  const s = new Set<number>();
  for (const u of unitsOf(i)) for (const j of UNITS[u]!) if (j !== i) s.add(j);
  return [...s].sort((a, b) => a - b);
});

export const sees = (a: number, b: number): boolean =>
  a !== b && (rowOf(a) === rowOf(b) || colOf(a) === colOf(b) || boxOf(a) === boxOf(b));

export const bit = (d: number): number => 1 << d;

export function popcount(m: number): number {
  let n = 0;
  for (let x = m; x; x &= x - 1) n++;
  return n;
}

/** ビットマスク → 数字の昇順 */
export function digitsOf(m: number): number[] {
  const out: number[] = [];
  for (let d = 1; d <= 9; d++) if (m & bit(d)) out.push(d);
  return out;
}

/** 立っているビットがちょうど 1 つならその数字、それ以外は 0 */
export function singleDigit(m: number): number {
  if (m === 0 || (m & (m - 1)) !== 0) return 0;
  return 31 - Math.clz32(m);
}

/** 81 文字の盤面か（'0'〜'9'） */
export const isBoardString = (s: string): boolean => /^[0-9]{81}$/.test(s);

export const parseBoard = (s: string): number[] => Array.from(s, (ch) => ch.charCodeAt(0) - 48);
export const boardString = (cells: readonly number[]): string => cells.join("");

/** ルール違反（同じ行・列・ブロックに同じ数字）になっているマス */
export function conflicts(cells: readonly number[]): Set<number> {
  const out = new Set<number>();
  for (const unit of UNITS) {
    const seen = new Map<number, number>();
    for (const i of unit) {
      const d = cells[i]!;
      if (!d) continue;
      const j = seen.get(d);
      if (j === undefined) seen.set(d, i);
      else {
        out.add(i);
        out.add(j);
      }
    }
  }
  return out;
}

/** 置いた数字だけから計算した候補（置いてあるマスは 0）。利用者のメモは使わない */
export function candidatesOf(cells: readonly number[]): number[] {
  const out = new Array<number>(CELLS).fill(0);
  for (let i = 0; i < CELLS; i++) {
    if (cells[i]) continue;
    let m = ALL;
    for (const j of PEERS[i]!) if (cells[j]) m &= ~bit(cells[j]!);
    out[i] = m;
  }
  return out;
}

/** 全部埋まっていて、ルール違反が無い（答えが 1 つの問題なら、これは正解と同じ） */
export function isComplete(cells: readonly number[]): boolean {
  return cells.every((d) => d > 0) && conflicts(cells).size === 0;
}

/** 数字ごとの置いた個数（index 1〜9） */
export function digitCounts(cells: readonly number[]): number[] {
  const out = new Array<number>(10).fill(0);
  for (const d of cells) if (d) out[d]!++;
  return out;
}

/** 手がかりが点対称（180° 回転で、手がかりのあるマスどうしが重なる） */
export function isPointSymmetric(givens: readonly number[]): boolean {
  for (let i = 0; i < CELLS; i++) if ((givens[i]! > 0) !== (givens[CELLS - 1 - i]! > 0)) return false;
  return true;
}

const BOX_NAMES = ["左上", "上", "右上", "左", "中央", "右", "左下", "下", "右下"];

/** 範囲の呼び名（画面の文言）。「3 行目」「5 列目」「左上のブロック」 */
export function unitName(u: number): string {
  if (u < N) return `${u + 1} 行目`;
  if (u < 2 * N) return `${u - N + 1} 列目`;
  return `${BOX_NAMES[u - 2 * N]}のブロック`;
}

/** マスの呼び名（「3 行 5 列」） */
export const cellName = (i: number): string => `${rowOf(i) + 1} 行 ${colOf(i) + 1} 列`;

/** ブロックの呼び名（読み上げ用。「第 2 ブロック」） */
export const boxNumberName = (i: number): string => `第 ${boxOf(i) + 1} ブロック`;
