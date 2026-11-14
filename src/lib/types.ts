// ドメイン型と Api インターフェース。app/api.ts が Supabase 実装を提供し、
// domtest はフェイク実装を注入する（このファイルが境界）。
import type { Dir } from "./grid";

export interface PublicSlot {
  id: string;
  dir: Dir;
  num: number;
  r: number;
  c: number;
  len: number;
  clue: string;
}

/** 配信用の問題（解答を含まない。puzzles.spec と同じ形） */
export interface PublicPuzzle {
  date: string;
  template: string;
  size: number;
  /** 7 行。'#' 黒 / '.' 白 */
  grid: string[];
  slots: PublicSlot[];
}

export interface CheckResult {
  /** 49 文字: '1' 正解 / '0' 誤り / '_' 空欄 / '#' 黒 */
  mask: string;
  correct: number;
  total: number;
  solved: boolean;
  /** 連携中のみ: サーバーに記録された累計チェック回数 */
  checks: number | null;
}

/** localStorage に持つ 1 日分の結果（xword:results:v1 の値） */
export interface LocalResult {
  cells: string;
  correctCells: number;
  totalCells: number;
  solved: boolean;
  checks: number;
  reveals: number;
  durationSec: number;
  /** ISO 8601 */
  solvedAt: string | null;
  /** 同期済みの記録帳 id 一覧 */
  syncedTo: string[];
}

/** サーバーの solves 行 */
export interface SolveRow {
  puzzleDate: string;
  cells: string;
  correctCells: number;
  totalCells: number;
  solved: boolean;
  checks: number;
  reveals: number;
  durationSec: number;
  solvedAt: string | null;
}

export interface SyncItem {
  date: string;
  cells: string;
  checks: number;
  reveals: number;
  durationSec: number;
  solvedAt: string | null;
}

export interface PuzzleResponse {
  /** サーバーが決めた JST 日付（p_date null のときは今日） */
  date: string;
  /** その日の問題。未登録なら null */
  puzzle: PublicPuzzle | null;
}

export interface DateList {
  /** 公開済み（JST 今日以前）の日付、新しい順 */
  dates: string[];
  /** 登録済みの最終日（未来を含む）。補充の目安 */
  latest: string | null;
  /** サーバーが決めた JST 今日 */
  today: string;
}

export interface Api {
  getPuzzle(date: string | null): Promise<PuzzleResponse>;
  listDates(): Promise<DateList>;
  /** code があればその記録帳に記録する。null なら採点だけ（何も記録しない） */
  checkGrid(date: string, cells: string, durationSec: number, code: string | null): Promise<CheckResult>;
  /** ヒント: 盤面 index（0〜48）の白マス 1 文字を返す（RPC reveal_cell）。code があれば reveals を記録 */
  revealCell(date: string, cell: number, code: string | null): Promise<string>;
  /** 新しい記録帳を作り、端末の記録を取り込む（RPC create_book） */
  createBook(items: SyncItem[]): Promise<BookSync>;
  /** コードの記録帳へ端末の記録を合流し、確定した全行を返す（RPC sync_results）。コード入力と起動時の同期を兼ねる */
  syncResults(code: string, items: SyncItem[]): Promise<BookSync>;
  /** 新しいコードを返す。古いコードは使えなくなる */
  rotateCode(code: string): Promise<string>;
  deleteBook(code: string): Promise<void>;
}

/** 記録帳との同期結果。code はサーバーが正規化したもの（端末にはこれを保存する） */
export interface BookSync {
  bookId: string;
  code: string;
  solves: SolveRow[];
}

/** この端末が連携している記録帳（localStorage の xword:link:v1）。code は記録帳を読み書きできる鍵 */
export interface Link {
  bookId: string;
  code: string;
}

/** localStorage の抽象（domtest はメモリ実装を注入） */
export interface KV {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/** boot に注入する依存一式 */
export interface AppDeps {
  api: Api;
  storage: KV;
  now(): number;
}
