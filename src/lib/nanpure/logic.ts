// 人の解き方（技法）で解く解答器。問題の段階の判定（生成）とヒント（画面）の両方がこれを使う
// （段階の基準とヒントに出る技法名がずれないように、技法の定義はここにしかない）。
//
// 1 手ずつ、易しい技法から順に試して最初に使えたものを適用する。どの技法も「確実に言えること」だけを使い、
// 仮定・連鎖・当てずっぽうは使わない。候補は置いた数字から計算し、技法で消した候補はその後も消えたままにする。
//
// 段階（tier）: 1 シングル / 2 ポインティング・クレーミング / 3 ペア・トリプル / 4 X-Wing・スカイスクレイパー・2-String Kite・XY-Wing
import {
  bit,
  boxOf,
  boxUnit,
  candidatesOf,
  CELLS,
  colOf,
  colUnit,
  digitsOf,
  N,
  PEERS,
  popcount,
  rowOf,
  rowUnit,
  sees,
  singleDigit,
  UNITS,
} from "./board";

export type Tier = 1 | 2 | 3 | 4;

export type TechId =
  | "full_house"
  | "hidden_single"
  | "naked_single"
  | "pointing"
  | "claiming"
  | "naked_pair"
  | "hidden_pair"
  | "naked_triple"
  | "hidden_triple"
  | "x_wing"
  | "skyscraper"
  | "two_string_kite"
  | "xy_wing";

/** 置く・消す の 1 件 */
export interface Mark {
  cell: number;
  digit: number;
}

export interface Step {
  tech: TechId;
  tier: Tier;
  /** 数字が決まるマス（シングル）。消すだけの手は null */
  place: Mark | null;
  /** 消せる候補 */
  elim: Mark[];
  /** 形を作っているマス（ヒントの 2 段目で光らせる） */
  cells: number[];
  /** どこで使うか（範囲の番号。board.ts の UNITS） */
  units: number[];
  digits: number[];
}

export interface LogicState {
  cells: number[];
  cand: number[];
}

export function stateFrom(cells: readonly number[]): LogicState {
  return { cells: [...cells], cand: candidatesOf(cells) };
}

export function applyStep(st: LogicState, step: Step): void {
  if (step.place) {
    const { cell, digit } = step.place;
    st.cells[cell] = digit;
    st.cand[cell] = 0;
    for (const j of PEERS[cell]!) st.cand[j]! &= ~bit(digit);
  }
  for (const e of step.elim) st.cand[e.cell]! &= ~bit(e.digit);
}

/** 矛盾している（候補の無い空きマス、どこにも入らない数字がある）。正しい盤面からは起きない */
export function isBroken(st: LogicState): boolean {
  for (let i = 0; i < CELLS; i++) if (!st.cells[i] && !st.cand[i]) return true;
  for (const unit of UNITS) {
    let placed = 0;
    let possible = 0;
    for (const i of unit) {
      if (st.cells[i]) placed |= bit(st.cells[i]!);
      else possible |= st.cand[i]!;
    }
    for (let d = 1; d <= 9; d++) if (!(placed & bit(d)) && !(possible & bit(d))) return true;
  }
  return false;
}

// ---- 共通の小道具 ----

const unitPlaced = (st: LogicState, u: number): number => {
  let m = 0;
  for (const i of UNITS[u]!) if (st.cells[i]) m |= bit(st.cells[i]!);
  return m;
};

/** 範囲 u で数字 d が入りうるマス */
const positions = (st: LogicState, u: number, d: number): number[] => UNITS[u]!.filter((i) => !st.cells[i] && st.cand[i]! & bit(d));

/** targets のうち d が候補にあるものを消す一覧 */
const elimsOf = (st: LogicState, targets: Iterable<number>, d: number): Mark[] => {
  const out: Mark[] = [];
  for (const i of targets) if (!st.cells[i] && st.cand[i]! & bit(d)) out.push({ cell: i, digit: d });
  return out;
};

function combos<T>(arr: readonly T[], k: number): T[][] {
  const out: T[][] = [];
  const rec = (start: number, acc: T[]) => {
    if (acc.length === k) {
      out.push([...acc]);
      return;
    }
    for (let i = start; i < arr.length; i++) {
      acc.push(arr[i]!);
      rec(i + 1, acc);
      acc.pop();
    }
  };
  rec(0, []);
  return out;
}

const BOX_UNITS = Array.from({ length: N }, (_, b) => 2 * N + b);
const LINE_UNITS = Array.from({ length: 2 * N }, (_, u) => u);
/** 単一の数字を探す順: ブロック → 行 → 列（日本の解き方の基本は、ブロックから見る） */
const SINGLE_ORDER = [...BOX_UNITS, ...LINE_UNITS];

// ---- tier 1: シングル ----

function fullHouse(st: LogicState): Step | null {
  for (const u of SINGLE_ORDER) {
    const empty = UNITS[u]!.filter((i) => !st.cells[i]);
    if (empty.length !== 1) continue;
    const i = empty[0]!;
    const d = singleDigit(0b1111111110 & ~unitPlaced(st, u));
    if (d && st.cand[i]! & bit(d)) return { tech: "full_house", tier: 1, place: { cell: i, digit: d }, elim: [], cells: [i], units: [u], digits: [d] };
  }
  return null;
}

function hiddenSingle(st: LogicState): Step | null {
  for (const u of SINGLE_ORDER) {
    const placed = unitPlaced(st, u);
    for (let d = 1; d <= 9; d++) {
      if (placed & bit(d)) continue;
      const pos = positions(st, u, d);
      if (pos.length === 1) return { tech: "hidden_single", tier: 1, place: { cell: pos[0]!, digit: d }, elim: [], cells: [pos[0]!], units: [u], digits: [d] };
    }
  }
  return null;
}

function nakedSingle(st: LogicState): Step | null {
  for (let i = 0; i < CELLS; i++) {
    if (st.cells[i]) continue;
    const d = singleDigit(st.cand[i]!);
    if (d) return { tech: "naked_single", tier: 1, place: { cell: i, digit: d }, elim: [], cells: [i], units: [boxUnit(i)], digits: [d] };
  }
  return null;
}

// ---- tier 2: ブロックと行・列の絞り込み ----

/** ブロックの中で d の候補が 1 本の行（列）に並ぶ → その行（列）のブロック外から d を消す */
function pointing(st: LogicState): Step | null {
  for (const bu of BOX_UNITS) {
    for (let d = 1; d <= 9; d++) {
      const pos = positions(st, bu, d);
      if (pos.length < 2) continue;
      for (const line of [rowUnit, colUnit]) {
        const l = line(pos[0]!);
        if (!pos.every((i) => line(i) === l)) continue;
        const elim = elimsOf(st, UNITS[l]!.filter((i) => boxUnit(i) !== bu), d);
        if (elim.length) return { tech: "pointing", tier: 2, place: null, elim, cells: pos, units: [bu, l], digits: [d] };
      }
    }
  }
  return null;
}

/** 行（列）の中で d の候補が 1 つのブロックに収まる → そのブロックの行（列）外から d を消す */
function claiming(st: LogicState): Step | null {
  for (const lu of LINE_UNITS) {
    for (let d = 1; d <= 9; d++) {
      const pos = positions(st, lu, d);
      if (pos.length < 2) continue;
      const bu = boxUnit(pos[0]!);
      if (!pos.every((i) => boxUnit(i) === bu)) continue;
      const inLine = new Set(UNITS[lu]);
      const elim = elimsOf(st, UNITS[bu]!.filter((i) => !inLine.has(i)), d);
      if (elim.length) return { tech: "claiming", tier: 2, place: null, elim, cells: pos, units: [lu, bu], digits: [d] };
    }
  }
  return null;
}

// ---- tier 3: ペア・トリプル ----

function nakedSubset(st: LogicState, k: number, tech: TechId): Step | null {
  for (let u = 0; u < UNITS.length; u++) {
    const empty = UNITS[u]!.filter((i) => !st.cells[i]);
    const small = empty.filter((i) => popcount(st.cand[i]!) >= 2 && popcount(st.cand[i]!) <= k);
    if (small.length < k) continue;
    for (const set of combos(small, k)) {
      const union = set.reduce((m, i) => m | st.cand[i]!, 0);
      if (popcount(union) !== k) continue;
      const others = empty.filter((i) => !set.includes(i));
      const elim: Mark[] = [];
      for (const d of digitsOf(union)) elim.push(...elimsOf(st, others, d));
      if (elim.length) return { tech, tier: 3, place: null, elim, cells: set, units: [u], digits: digitsOf(union) };
    }
  }
  return null;
}

function hiddenSubset(st: LogicState, k: number, tech: TechId): Step | null {
  for (let u = 0; u < UNITS.length; u++) {
    const placed = unitPlaced(st, u);
    const ds: number[] = [];
    for (let d = 1; d <= 9; d++) {
      if (placed & bit(d)) continue;
      const n = positions(st, u, d).length;
      if (n >= 2 && n <= k) ds.push(d);
    }
    if (ds.length < k) continue;
    for (const set of combos(ds, k)) {
      const cells = new Set<number>();
      for (const d of set) for (const i of positions(st, u, d)) cells.add(i);
      if (cells.size !== k) continue;
      const keep = set.reduce((m, d) => m | bit(d), 0);
      const elim: Mark[] = [];
      for (const i of cells) for (const d of digitsOf(st.cand[i]! & ~keep)) elim.push({ cell: i, digit: d });
      if (elim.length) return { tech, tier: 3, place: null, elim, cells: [...cells].sort((a, b) => a - b), units: [u], digits: set };
    }
  }
  return null;
}

// ---- tier 4: 1 つの数字の形・XY-Wing ----

/** 行（または列）ごとの、d が入りうる位置（もう一方の座標）。ちょうど 2 か所の線だけ */
function conjugateLines(st: LogicState, d: number, byRow: boolean): { line: number; cells: [number, number] }[] {
  const out: { line: number; cells: [number, number] }[] = [];
  for (let l = 0; l < N; l++) {
    const pos = positions(st, byRow ? l : N + l, d);
    if (pos.length === 2) out.push({ line: l, cells: [pos[0]!, pos[1]!] });
  }
  return out;
}

function xWing(st: LogicState): Step | null {
  for (let d = 1; d <= 9; d++) {
    for (const byRow of [true, false]) {
      const cross = byRow ? colOf : rowOf;
      const lines = conjugateLines(st, d, byRow);
      for (const [a, b] of combos(lines, 2)) {
        const xa = a!.cells.map(cross);
        const xb = b!.cells.map(cross);
        if (xa[0] !== xb[0] || xa[1] !== xb[1]) continue;
        const pattern = [...a!.cells, ...b!.cells];
        const targets: number[] = [];
        for (const x of xa) for (const i of UNITS[byRow ? N + x! : x!]!) if (!pattern.includes(i)) targets.push(i);
        const elim = elimsOf(st, targets, d);
        if (elim.length) {
          const lineUnit = (l: number) => (byRow ? l : N + l);
          return { tech: "x_wing", tier: 4, place: null, elim, cells: pattern.sort((p, q) => p - q), units: [lineUnit(a!.line), lineUnit(b!.line)], digits: [d] };
        }
      }
    }
  }
  return null;
}

/** 候補が 2 つの線 2 本が片端でそろう → 反対側の 2 端の両方から見えるマスでは d が入らない */
function skyscraper(st: LogicState): Step | null {
  for (let d = 1; d <= 9; d++) {
    for (const byRow of [true, false]) {
      const cross = byRow ? colOf : rowOf;
      const lines = conjugateLines(st, d, byRow);
      for (const [a, b] of combos(lines, 2)) {
        for (let ia = 0; ia < 2; ia++) {
          for (let ib = 0; ib < 2; ib++) {
            const baseA = a!.cells[ia]!;
            const baseB = b!.cells[ib]!;
            const topA = a!.cells[1 - ia]!;
            const topB = b!.cells[1 - ib]!;
            if (cross(baseA) !== cross(baseB) || cross(topA) === cross(topB)) continue;
            const targets: number[] = [];
            for (let i = 0; i < CELLS; i++) if (i !== topA && i !== topB && sees(i, topA) && sees(i, topB)) targets.push(i);
            const elim = elimsOf(st, targets, d);
            if (elim.length) {
              const lineUnit = (l: number) => (byRow ? l : N + l);
              return { tech: "skyscraper", tier: 4, place: null, elim, cells: [baseA, topA, baseB, topB], units: [lineUnit(a!.line), lineUnit(b!.line)], digits: [d] };
            }
          }
        }
      }
    }
  }
  return null;
}

/** 候補が 2 つの行と列が、片端どうし同じブロックでつながる → もう片端の 2 マスの両方から見えるマスでは d が入らない */
function twoStringKite(st: LogicState): Step | null {
  for (let d = 1; d <= 9; d++) {
    const rows = conjugateLines(st, d, true);
    const cols = conjugateLines(st, d, false);
    for (const r of rows) {
      for (const c of cols) {
        const all = [...r.cells, ...c.cells];
        if (new Set(all).size !== 4) continue;
        for (let ir = 0; ir < 2; ir++) {
          for (let ic = 0; ic < 2; ic++) {
            const x = r.cells[ir]!;
            const y = c.cells[ic]!;
            const rOther = r.cells[1 - ir]!;
            const cOther = c.cells[1 - ic]!;
            if (boxOf(x) !== boxOf(y) || boxOf(rOther) === boxOf(x) || boxOf(cOther) === boxOf(x)) continue;
            const targets: number[] = [];
            for (let i = 0; i < CELLS; i++) if (!all.includes(i) && sees(i, rOther) && sees(i, cOther)) targets.push(i);
            const elim = elimsOf(st, targets, d);
            if (elim.length) return { tech: "two_string_kite", tier: 4, place: null, elim, cells: [rOther, x, y, cOther], units: [r.line, N + c.line], digits: [d] };
          }
        }
      }
    }
  }
  return null;
}

/** 候補 {x,y} の中心と、そこから見える {x,z}・{y,z} の 2 マス → 2 マスの両方から見えるマスでは z が入らない */
function xyWing(st: LogicState): Step | null {
  for (let p = 0; p < CELLS; p++) {
    if (st.cells[p] || popcount(st.cand[p]!) !== 2) continue;
    const [x, y] = digitsOf(st.cand[p]!) as [number, number];
    const wings = PEERS[p]!.filter((i) => !st.cells[i] && popcount(st.cand[i]!) === 2);
    for (const a of wings) {
      const ca = st.cand[a]!;
      if (!(ca & bit(x)) || ca & bit(y)) continue;
      const z = singleDigit(ca & ~bit(x));
      for (const b of wings) {
        if (b === a || st.cand[b] !== (bit(y) | bit(z))) continue;
        const targets: number[] = [];
        for (let i = 0; i < CELLS; i++) if (i !== p && i !== a && i !== b && sees(i, a) && sees(i, b)) targets.push(i);
        const elim = elimsOf(st, targets, z);
        if (elim.length) return { tech: "xy_wing", tier: 4, place: null, elim, cells: [p, a, b], units: [boxUnit(p)], digits: [x, y, z] };
      }
    }
  }
  return null;
}

/** 技法の一覧（探す順＝易しい順）。name は画面に出す名前 */
export const TECHS: readonly { id: TechId; tier: Tier; name: string; find: (st: LogicState) => Step | null }[] = [
  { id: "full_house", tier: 1, name: "残り 1 マス", find: fullHouse },
  { id: "hidden_single", tier: 1, name: "入る場所が 1 つだけの数字", find: hiddenSingle },
  { id: "naked_single", tier: 1, name: "入る数字が 1 つだけのマス", find: nakedSingle },
  { id: "pointing", tier: 2, name: "ポインティング（ブロックから行・列へ）", find: pointing },
  { id: "claiming", tier: 2, name: "クレーミング（行・列からブロックへ）", find: claiming },
  { id: "naked_pair", tier: 3, name: "ネイキッドペア", find: (st) => nakedSubset(st, 2, "naked_pair") },
  { id: "hidden_pair", tier: 3, name: "ヒドゥンペア", find: (st) => hiddenSubset(st, 2, "hidden_pair") },
  { id: "naked_triple", tier: 3, name: "ネイキッドトリプル", find: (st) => nakedSubset(st, 3, "naked_triple") },
  { id: "hidden_triple", tier: 3, name: "ヒドゥントリプル", find: (st) => hiddenSubset(st, 3, "hidden_triple") },
  { id: "x_wing", tier: 4, name: "X-Wing", find: xWing },
  { id: "skyscraper", tier: 4, name: "スカイスクレイパー", find: skyscraper },
  { id: "two_string_kite", tier: 4, name: "2-String Kite", find: twoStringKite },
  { id: "xy_wing", tier: 4, name: "XY-Wing", find: xyWing },
];

export const techName = (id: TechId): string => TECHS.find((t) => t.id === id)!.name;

/** 今の状態で使える最も易しい 1 手（maxTier まで）。無ければ null */
export function nextStep(st: LogicState, maxTier: Tier = 4): Step | null {
  for (const t of TECHS) {
    if (t.tier > maxTier) break;
    const s = t.find(st);
    if (s) return s;
  }
  return null;
}

/** シングルで数字が決まるマスの数（その局面で「次に打てる手」の多さ。Pelánek の分岐数の代わり） */
export function singlesAvailable(st: LogicState): number {
  const cells = new Set<number>();
  for (let i = 0; i < CELLS; i++) if (!st.cells[i] && singleDigit(st.cand[i]!)) cells.add(i);
  for (let u = 0; u < UNITS.length; u++) {
    const placed = unitPlaced(st, u);
    for (let d = 1; d <= 9; d++) {
      if (placed & bit(d)) continue;
      const pos = positions(st, u, d);
      if (pos.length === 1) cells.add(pos[0]!);
    }
  }
  return cells.size;
}

/** 序盤として数える手数（Pelánek: 後半はどの問題も打てる手が多く、難しさの差が出ない） */
export const OPENING_STEPS = 25;

export interface Grade {
  /** maxTier までの技法で最後まで解けた */
  solved: boolean;
  /** 使った最も難しい技法の段階（手が要らなければ 0） */
  tier: number;
  steps: Step[];
  /** 段階ごとの使用回数（index 1〜4） */
  tierUses: number[];
  /** 最初の局面でシングルで決まるマスの数 */
  initialSingles: number;
  /** 序盤 OPENING_STEPS 手の、各局面でシングルで決まるマスの数の平均 */
  branching: number;
  /** 消すだけの手（tier 2 以上）の数 */
  elimSteps: number;
}

/** 手がかりから人の技法だけで解く。maxTier を超える技法は使わない */
export function grade(givens: readonly number[], maxTier: Tier = 4): Grade {
  const st = stateFrom(givens);
  const steps: Step[] = [];
  const samples: number[] = [];
  let solved = false;
  for (;;) {
    if (st.cells.every((d) => d > 0)) {
      solved = true;
      break;
    }
    if (isBroken(st)) break;
    if (steps.length < OPENING_STEPS) samples.push(singlesAvailable(st));
    const step = nextStep(st, maxTier);
    if (!step) break;
    applyStep(st, step);
    steps.push(step);
  }
  const tierUses = [0, 0, 0, 0, 0];
  for (const s of steps) tierUses[s.tier]!++;
  return {
    solved,
    tier: steps.reduce((m, s) => Math.max(m, s.tier), 0),
    steps,
    tierUses,
    initialSingles: samples[0] ?? 0,
    branching: samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : 0,
    elimSteps: steps.filter((s) => !s.place).length,
  };
}
