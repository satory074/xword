// 端末保存（localStorage）の形と、同期のマージ順序。
// キーはバージョン付き（majolica / mahjong-ime 方式）。betterSolve は SQL solve_better の鏡像。
import type { KV, Link, LocalResult, SolveRow } from "./types";

export const RESULTS_KEY = "xword:results:v1";
/** ナンプレの結果（日付は両方のゲームで重なるので、必ず別のキーに置く） */
export const NANPURE_RESULTS_KEY = "xword:nanpure:results:v1";
export const progressKey = (date: string): string => `xword:progress:v1:${date}`;

export type ResultsMap = Record<string, LocalResult>;

/** 入力途中の状態（xword:progress:v1:<date> の値） */
export interface Progress {
  cells: string;
  elapsedSec: number;
  checks: number;
  reveals: number;
  /** ヒントで埋めたマス（0..48） */
  revealed: number[];
}

export function readProgress(kv: KV, date: string): Progress | null {
  const raw = kv.get(progressKey(date));
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<Progress>;
    if (typeof p.cells !== "string") return null;
    return {
      cells: p.cells,
      elapsedSec: Number(p.elapsedSec ?? 0),
      checks: Number(p.checks ?? 0),
      reveals: Number(p.reveals ?? 0),
      revealed: Array.isArray(p.revealed) ? p.revealed.map(Number) : [],
    };
  } catch {
    return null;
  }
}

export function writeProgress(kv: KV, date: string, p: Progress): void {
  kv.set(progressKey(date), JSON.stringify(p));
}

export function clearProgress(kv: KV, date: string): void {
  kv.remove(progressKey(date));
}

export function readResults(kv: KV, key: string = RESULTS_KEY): ResultsMap {
  const raw = kv.get(key);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: ResultsMap = {};
    for (const [date, v] of Object.entries(parsed as Record<string, Partial<LocalResult>>)) {
      if (!v || typeof v.cells !== "string") continue;
      out[date] = {
        cells: v.cells,
        correctCells: Number(v.correctCells ?? 0),
        totalCells: Number(v.totalCells ?? 0),
        solved: v.solved === true,
        checks: Number(v.checks ?? 0),
        reveals: Number(v.reveals ?? 0),
        durationSec: Number(v.durationSec ?? 0),
        solvedAt: typeof v.solvedAt === "string" ? v.solvedAt : null,
        syncedTo: Array.isArray(v.syncedTo) ? v.syncedTo.filter((s) => typeof s === "string") : [],
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function writeResults(kv: KV, map: ResultsMap, key: string = RESULTS_KEY): void {
  kv.set(key, JSON.stringify(map));
}

export function writeResult(kv: KV, date: string, result: LocalResult, key: string = RESULTS_KEY): void {
  const map = readResults(kv, key);
  map[date] = result;
  writeResults(kv, map, key);
}

/** その記録帳へ未同期の結果 */
export function unsyncedFor(kv: KV, bookId: string, key: string = RESULTS_KEY): [string, LocalResult][] {
  return Object.entries(readResults(kv, key)).filter(([, r]) => !r.syncedTo.includes(bookId));
}

export function markSynced(kv: KV, bookId: string, dates: string[], key: string = RESULTS_KEY): void {
  const map = readResults(kv, key);
  for (const d of dates) {
    const r = map[d];
    if (r && !r.syncedTo.includes(bookId)) r.syncedTo = [...r.syncedTo, bookId];
  }
  writeResults(kv, map, key);
}

/**
 * サーバーの行を真実として端末の結果一覧へ反映（他端末の記録もここで取り込まれる。入力途中はローカルのまま）。
 * key はそのゲームの結果のキー（間違えると同じ日付のもう一方のゲームの記録を上書きする）
 */
export function applyServerRows(kv: KV, bookId: string, rows: SolveRow[], key: string = RESULTS_KEY): void {
  const map = readResults(kv, key);
  for (const row of rows) map[row.puzzleDate] = resultFromRow(row, bookId);
  writeResults(kv, map, key);
}

// ---- 引き継ぎコードの連携（xword:link:v1）。code は記録帳を読み書きできる鍵なので、共有テキスト等に混ぜない ----
export const LINK_KEY = "xword:link:v1";

export function readLink(kv: KV): Link | null {
  const raw = kv.get(LINK_KEY);
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Link>;
    return typeof v.bookId === "string" && typeof v.code === "string" && v.code ? { bookId: v.bookId, code: v.code } : null;
  } catch {
    return null;
  }
}

export function writeLink(kv: KV, link: Link): void {
  kv.set(LINK_KEY, JSON.stringify(link));
}

export function clearLink(kv: KV): void {
  kv.remove(LINK_KEY);
}

type Comparable = Pick<LocalResult, "solved" | "reveals" | "checks" | "correctCells" | "durationSec">;

/**
 * a が b より良い記録か。辞書順 (solved, -reveals, -checks, correctCells, -durationSec)。
 * SQL の solve_better と同じ順序を保つこと。
 */
export function betterSolve(a: Comparable, b: Comparable): boolean {
  const ka = [a.solved ? 1 : 0, -a.reveals, -a.checks, a.correctCells, -a.durationSec];
  const kb = [b.solved ? 1 : 0, -b.reveals, -b.checks, b.correctCells, -b.durationSec];
  for (let i = 0; i < ka.length; i++) {
    if (ka[i]! > kb[i]!) return true;
    if (ka[i]! < kb[i]!) return false;
  }
  return false;
}

/** サーバー行 → ローカル結果（同期済みとして保持する） */
export function resultFromRow(row: SolveRow, bookId: string): LocalResult {
  return {
    cells: row.cells,
    correctCells: row.correctCells,
    totalCells: row.totalCells,
    solved: row.solved,
    checks: row.checks,
    reveals: row.reveals,
    durationSec: row.durationSec,
    solvedAt: row.solvedAt,
    syncedTo: [bookId],
  };
}

/** メモリ KV（テストと localStorage 不可環境のフォールバック） */
export function memoryKV(init?: Record<string, string>): KV {
  const m = new Map<string, string>(Object.entries(init ?? {}));
  return {
    get: (k) => m.get(k) ?? null,
    set: (k, v) => {
      m.set(k, v);
    },
    remove: (k) => {
      m.delete(k);
    },
  };
}
