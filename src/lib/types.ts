// ドメイン型と Api インターフェース。app/api.ts が Supabase 実装を提供し、
// domtest はフェイク実装を注入する（このファイルが境界）。
import type { Dir } from "./grid";
import type { GameKey } from "./routes";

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
  /** クロスワードは 49 文字: '1' 正解 / '0' 誤り / '_' 空欄 / '#' 黒。ナンプレは 81 文字で '#' の代わりに 'g'（手がかり） */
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
  /** 今日の問題を開いた（ランキングの時計の始まり。RPC open_puzzle。今日以外の日付はサーバーが無視する） */
  openPuzzle(date: string, code: string): Promise<OpenResult>;
  /** その日のランキング（RPC get_ranking。date が null なら今日）。code があれば自分の行（me）も返る */
  getRanking(date: string | null, code: string | null): Promise<Ranking>;
  /** ランキングの名前を付ける・変える・消す（null）。サーバーが正規化した名前（または null）を返す */
  setRankingName(code: string, name: string | null): Promise<string | null>;
  /** 連続日数のランキング（RPC streak_ranking。ゲームごと）。code があれば自分の行（me）も返る */
  getStreakRanking(game: GameKey, code: string | null): Promise<StreakRanking>;
  /** ナンプレ（007 の nanpure_* RPC）。記録帳（コード・名前）はクロスワードと共通 */
  nanpure: NanpureApi;
}

/** 配信用のナンプレ（解答を含まない） */
export interface NanpurePublic {
  date: string;
  /** 81 文字。'0' が空欄 */
  givens: string;
  /** 1 初級 / 2 中級 / 3 上級 / 4 難問 */
  level: number;
}

export interface NanpureResponse {
  date: string;
  puzzle: NanpurePublic | null;
}

export interface NanpureDateList extends DateList {
  /** 公開済みの日付 → 段階 */
  levels: Record<string, number>;
}

/** ヒントの前の確認（mask は CheckResult と同じ記号。'0' が誤り） */
export interface NanpureHintCheck {
  mask: string;
  wrong: number;
  /** 連携中のみ: サーバーに記録されたヒント数 */
  hints: number | null;
}

export interface NanpureApi {
  get(date: string | null): Promise<NanpureResponse>;
  listDates(): Promise<NanpureDateList>;
  /** mask は 81 文字: 'g' 手がかり / '1' 正解 / '0' 誤り / '_' 空欄 */
  check(date: string, cells: string, durationSec: number, code: string | null): Promise<CheckResult>;
  hint(date: string, cells: string, code: string | null): Promise<NanpureHintCheck>;
  /** 記録帳へ端末のナンプレの記録を合流し、確定した全行を返す（記録帳の作成はクロスワードの createBook） */
  sync(code: string, items: SyncItem[]): Promise<BookSync>;
  open(date: string, code: string): Promise<OpenResult>;
  ranking(date: string | null, code: string | null): Promise<Ranking>;
}

/** open_puzzle の結果。opened: 今日の時計が動いている / named: ランキングの名前がある（＝参加中） */
export interface OpenResult {
  opened: boolean;
  named: boolean;
}

/** ランキングの 1 行。sec はサーバーが測ったタイム（その日に最初に開いた時刻から完答まで。一時停止しても止まらない） */
export interface RankingRow {
  rank: number;
  name: string;
  sec: number;
  reveals: number;
  checks: number;
  /** ISO 8601 */
  solvedAt: string;
}

/** 自分（コードの記録帳）の状態。name が null なら未参加。entry はその日に載っていれば自分の行 */
export interface RankingMe {
  name: string | null;
  entry: RankingRow | null;
}

export interface Ranking {
  date: string;
  /** サーバーが決めた JST 今日 */
  today: string;
  /** その日に載っている人数 */
  total: number;
  /** 上位 50 件まで */
  rows: RankingRow[];
  /** コードを渡したときだけ */
  me: RankingMe | null;
}

/**
 * 連続日数のランキングの 1 行（008 の streak_ranking）。数えるのは「日ごとのランキングに載った日」だけで、
 * 過去の問題を後から解いた日・端末からの取り込みは数えない（端末の連続日数 stats.ts とは一致しないことがある）
 */
export interface StreakRow {
  /** 同じ日数は同じ順位 */
  rank: number;
  name: string;
  /** 今続いている日数（今日がまだでも昨日まで続いていれば数える） */
  current: number;
  /** 最長 */
  best: number;
  /** 今日の分がもう載っている */
  todayDone: boolean;
}

/** 自分の状態。name が null なら未参加。rank が null なら載っていない（日数は名前が無くても返る） */
export interface StreakMe {
  name: string | null;
  rank: number | null;
  /** 並びの位置（1 始まり）。同じ順位が並ぶので、表の中の自分の行は rank ではなくこれで見分ける */
  pos: number | null;
  current: number;
  best: number;
  todayDone: boolean;
}

export interface StreakRanking {
  /** サーバーが決めた JST 今日 */
  today: string;
  /** 今続いている人数（名前あり・掲載停止でない） */
  total: number;
  /** 上位 50 件まで */
  rows: StreakRow[];
  /** コードを渡したときだけ */
  me: StreakMe | null;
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
