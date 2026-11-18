// ナンプレの端末保存（localStorage）。結果の一覧は ../storage.ts の関数に NANPURE_RESULTS_KEY を渡して使う。
import type { KV } from "../types";
import { CELLS } from "./board";

export const nanpureProgressKey = (date: string): string => `xword:nanpure:progress:v1:${date}`;
/** 紙の問題（1 問だけ。記録・同期・ランキングの対象外） */
export const PAPER_KEY = "xword:nanpure:paper:v1";

/** 毎日の問題の入力途中（xword:nanpure:progress:v1:<date>） */
export interface NanpureProgress {
  /** 81 文字（手がかりも含む。'0' が空欄） */
  cells: string;
  /** マスごとのメモ（ビットマスク） */
  notes: number[];
  elapsedSec: number;
  checks: number;
  reveals: number;
  /** ヒントの 3 段目で数字を入れたマス */
  revealed: number[];
}

const okCells = (s: unknown): s is string => typeof s === "string" && /^[0-9]{81}$/.test(s);
const okNotes = (a: unknown): number[] =>
  Array.isArray(a) && a.length === CELLS ? a.map((m) => (Number.isInteger(m) ? Number(m) & 0b1111111110 : 0)) : new Array<number>(CELLS).fill(0);

export function readNanpureProgress(kv: KV, date: string): NanpureProgress | null {
  const raw = kv.get(nanpureProgressKey(date));
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<NanpureProgress>;
    if (!okCells(p.cells)) return null;
    return {
      cells: p.cells,
      notes: okNotes(p.notes),
      elapsedSec: Number(p.elapsedSec ?? 0),
      checks: Number(p.checks ?? 0),
      reveals: Number(p.reveals ?? 0),
      revealed: Array.isArray(p.revealed) ? p.revealed.map(Number).filter((i) => i >= 0 && i < CELLS) : [],
    };
  } catch {
    return null;
  }
}

export function writeNanpureProgress(kv: KV, date: string, p: NanpureProgress): void {
  kv.set(nanpureProgressKey(date), JSON.stringify(p));
}

export function clearNanpureProgress(kv: KV, date: string): void {
  kv.remove(nanpureProgressKey(date));
}

/** 紙の問題。phase: input = 手がかりを入れている / solve = 解いている / done = 完成 */
export interface PaperState {
  phase: "input" | "solve" | "done";
  givens: string;
  cells: string;
  notes: number[];
  elapsedSec: number;
}

export function readPaper(kv: KV): PaperState | null {
  const raw = kv.get(PAPER_KEY);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<PaperState>;
    if (!okCells(p.givens) || !okCells(p.cells)) return null;
    const phase = p.phase === "solve" || p.phase === "done" ? p.phase : "input";
    return { phase, givens: p.givens, cells: p.cells, notes: okNotes(p.notes), elapsedSec: Number(p.elapsedSec ?? 0) };
  } catch {
    return null;
  }
}

export function writePaper(kv: KV, p: PaperState): void {
  kv.set(PAPER_KEY, JSON.stringify(p));
}

export function clearPaper(kv: KV): void {
  kv.remove(PAPER_KEY);
}
