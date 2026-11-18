// ヒント: 「次に数字が決まる 1 マス」までの手順と、3 段の文言（純ロジック）。
// 候補は利用者のメモを使わず、置かれた数字から計算し直す（メモで正解の候補を消していても、的外れにならない）。
// 置かれた数字が正しいことは、呼ぶ前にサーバーで確かめてある前提（間違いがあれば画面はそちらを先に知らせる）。
//   1 段目: 技法の名前と場所 / 2 段目: 形を作っているマスを光らせる / 3 段目: 決まるマスと数字
import { cellName, digitsOf, PEERS, UNITS, unitName } from "./board";
import { applyStep, nextStep, stateFrom, techName, type Mark, type Step } from "./logic";

export interface HintPlan {
  /** 名前を出す手（数字が決まる直前の「消す」手。無ければ数字が決まる手そのもの） */
  key: Step;
  /** key より前に要る「消す」手（文言で触れるだけ） */
  before: Step[];
  /** 数字が決まる手 */
  place: Step;
  target: Mark;
  /** 手順を作ったときの盤面（2 段目で「理由」のマスを探すのに使う） */
  board: number[];
}

/** 今の盤面（手がかり＋置いた数字）から、次に数字が決まるまでの手順。空きが無い・手が見つからなければ null */
export function planHint(cells: readonly number[]): HintPlan | null {
  if (cells.every((d) => d > 0)) return null;
  const st = stateFrom(cells);
  const elims: Step[] = [];
  for (let k = 0; k < 200; k++) {
    const step = nextStep(st);
    if (!step) return null;
    if (step.place) {
      // シングルは消す手より先に探すので、消す手の後に初めて出たシングルは、直前の消す手で生まれたもの
      const key = elims[elims.length - 1] ?? step;
      return { key, before: elims.slice(0, -1), place: step, target: step.place, board: [...cells] };
    }
    elims.push(step);
    applyStep(st, step);
  }
  return null;
}

const where = (s: Step): string => s.units.map(unitName).join("と");
const ds = (xs: number[]): string => xs.join("・");

/** 1 段目: 技法の名前と場所 */
export function hintStage1(p: HintPlan): string {
  const k = p.key;
  const head = `${where(k)}で「${techName(k.tech)}」が使えます。`;
  if (!k.place) return `${head}使うと、数字が 1 つ決まるマスが出てきます。`;
  return head;
}

export interface Stage2 {
  /** 光らせるマス（形・理由になっているマス） */
  cells: number[];
  /** 枠で示すマス（候補を消せるマス・入らないマスなど） */
  elim: number[];
  text: string;
  /** 凡例: [光らせるマスの意味, 枠のマスの意味（無ければ null）] */
  legend: [string, string | null];
}

/**
 * 2 段目: 光らせるマスと、その説明。答えのマスと数字はまだ言わない（3 段目で出す）。
 * シングルは「理由」を光らせる: 入る場所が 1 つの数字は、その数字が置かれているマスと、そのせいで入らない空きマス。
 * 入る数字が 1 つのマスは、同じ行・列・ブロックの数字と、そのマス（数字は言わない）
 */
export function hintStage2(p: HintPlan): Stage2 {
  const k = p.key;
  const d = k.digits;
  const elim = [...new Set(k.elim.map((e) => e.cell))];
  const pre = p.before.length ? `（その前に、ほかの絞り込みも ${p.before.length} つ使っています）` : "";
  const board = p.board;
  if (k.tech === "full_house") {
    const u = k.units[0]!;
    return {
      cells: UNITS[u]!.filter((i) => board[i]! > 0),
      elim: [],
      text: `${unitName(u)}は 8 マスが埋まっています。足りない数字を探してください。`,
      legend: ["埋まっているマス", null],
    };
  }
  if (k.tech === "hidden_single") {
    const u = k.units[0]!;
    const digit = d[0]!;
    const others = UNITS[u]!.filter((i) => board[i] === 0 && i !== p.target.cell);
    const blockers = new Set<number>();
    for (const e of others) {
      const b = PEERS[e]!.find((j) => board[j] === digit);
      if (b !== undefined) blockers.add(b);
    }
    return {
      cells: [...blockers].sort((a, b) => a - b),
      elim: others,
      text: `${unitName(u)}の空きマスのうち、枠のマスは光っている ${digit} と同じ行・列・ブロックにあるので、${digit} が入りません。${digit} が入れるのは残りの 1 マスだけです。`,
      legend: [`置かれている ${digit}`, `${digit} が入らないマス`],
    };
  }
  if (k.tech === "naked_single") {
    const t = p.target.cell;
    return {
      cells: PEERS[t]!.filter((j) => board[j]! > 0),
      elim: [t],
      text: "枠のマスと同じ行・列・ブロックにある数字（光っているマス）を除くと、枠のマスに入れる数字は 1 つしか残りません。",
      legend: ["同じ行・列・ブロックの数字", "数字が 1 つに決まるマス"],
    };
  }
  let text: string;
  switch (k.tech) {
    case "pointing":
      text = `${unitName(k.units[0]!)}では ${d[0]} の候補が光っているマスだけで、${unitName(k.units[1]!)}に並んでいます。${unitName(k.units[1]!)}のほかのマスからは ${d[0]} を消せます。`;
      break;
    case "claiming":
      text = `${unitName(k.units[0]!)}では ${d[0]} の候補が光っているマスだけで、${unitName(k.units[1]!)}の中に収まっています。${unitName(k.units[1]!)}のほかのマスからは ${d[0]} を消せます。`;
      break;
    case "naked_pair":
    case "naked_triple":
      text = `${unitName(k.units[0]!)}の光っている ${k.cells.length} マスには ${ds(d)} しか入りません。${unitName(k.units[0]!)}のほかのマスからは ${ds(d)} を消せます。`;
      break;
    case "hidden_pair":
    case "hidden_triple":
      text = `${unitName(k.units[0]!)}で ${ds(d)} が入れるのは、光っている ${k.cells.length} マスだけです。そのマスからは、ほかの候補を消せます。`;
      break;
    case "x_wing":
      text = `${d[0]} の候補が、${where(k)}では光っているマスの 2 か所ずつにしかなく、位置がそろっています。そろった 2 本の線のほかのマスからは ${d[0]} を消せます。`;
      break;
    case "skyscraper":
      text = `${d[0]} の候補が 2 か所ずつしかない ${where(k)}が、片方の端でそろっています。もう片方の端の 2 マスのどちらかには必ず ${d[0]} が入るので、両方から見えるマスからは ${d[0]} を消せます。`;
      break;
    case "two_string_kite":
      text = `${d[0]} の候補が 2 か所ずつしかない行と列が、同じブロックの中でつながっています。両端の 2 マスのどちらかには必ず ${d[0]} が入るので、両方から見えるマスからは ${d[0]} を消せます。`;
      break;
    case "xy_wing":
      text = `候補が ${d[0]}・${d[1]} の中心のマスと、そこから見える ${d[0]}・${d[2]} と ${d[1]}・${d[2]} のマスの組です。2 つの羽のどちらかには必ず ${d[2]} が入るので、両方から見えるマスからは ${d[2]} を消せます。`;
      break;
  }
  return { cells: k.cells, elim, text: text + pre, legend: ["形を作っているマス", "候補を消せるマス"] };
}

/** 3 段目: 決まるマスと数字 */
export function hintStage3(p: HintPlan): string {
  return `${cellName(p.target.cell)}は ${p.target.digit} です。`;
}

/** 候補のビットマスクを「1・5・9」の形に（読み上げ用） */
export const candText = (m: number): string => ds(digitsOf(m));
