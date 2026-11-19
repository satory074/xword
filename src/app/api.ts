// Api インターフェース（src/lib/types.ts）の Supabase 実装。
// snake_case ⇔ camelCase の変換とエラーの日本語化はここで完結させる。
import { toApiError } from "../lib/errors";
import type {
  Api,
  BookSync,
  CheckResult,
  DateList,
  NanpureApi,
  NanpureDateList,
  NanpureHintCheck,
  NanpureResponse,
  OpenResult,
  PublicPuzzle,
  PuzzleResponse,
  Ranking,
  RankingRow,
  SolveRow,
  StreakRanking,
  StreakRow,
  SyncItem,
} from "../lib/types";
import { getSupabase } from "./supabase";

function fail(error: { message: string }): never {
  throw toApiError(error.message);
}

/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase 行の境界変換 */
type Row = Record<string, any>;

// p_code はあるときだけ送る（無いときの呼び出しは 005 以前の署名とも一致する）
const withCode = (code: string | null) => (code ? { p_code: code } : {});

function mapBook(r: Row): BookSync {
  return { bookId: r.book_id, code: r.code, solves: ((r.solves as Row[]) ?? []).map(mapSolve) };
}

function mapSolve(row: Row): SolveRow {
  return {
    puzzleDate: row.puzzle_date,
    cells: row.cells,
    correctCells: Number(row.correct_cells),
    totalCells: Number(row.total_cells),
    solved: row.solved === true,
    checks: Number(row.checks),
    reveals: Number(row.reveals),
    durationSec: Number(row.duration_sec),
    solvedAt: row.solved_at ?? null,
  };
}

function mapCheck(r: Row): CheckResult {
  return {
    mask: r.mask,
    correct: Number(r.correct),
    total: Number(r.total),
    solved: r.solved === true,
    checks: r.checks === null || r.checks === undefined ? null : Number(r.checks),
  };
}

function mapRanking(r: Row): Ranking {
  const me = (r.me as Row | null) ?? null;
  return {
    date: r.date,
    today: r.today,
    total: Number(r.total),
    rows: ((r.rows as Row[]) ?? []).map(mapRank),
    // rank が null なら名前はあってもその日は載っていない
    me: me ? { name: me.name ?? null, entry: me.rank === null || me.rank === undefined ? null : mapRank(me) } : null,
  };
}

function mapRank(r: Row): RankingRow {
  return {
    rank: Number(r.rank),
    name: String(r.name ?? ""),
    sec: Number(r.sec),
    reveals: Number(r.reveals),
    checks: Number(r.checks),
    solvedAt: String(r.solved_at),
  };
}

function mapStreak(r: Row): StreakRanking {
  const me = (r.me as Row | null) ?? null;
  return {
    today: r.today,
    total: Number(r.total),
    rows: ((r.rows as Row[]) ?? []).map((x): StreakRow => ({ ...mapStreakCounts(x), rank: Number(x.rank), name: String(x.name ?? "") })),
    me: me
      ? { ...mapStreakCounts(me), name: me.name ?? null, rank: numOrNull(me.rank), pos: numOrNull(me.pos) }
      : null,
  };
}

const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function mapStreakCounts(r: Row): { current: number; best: number; todayDone: boolean } {
  return { current: Number(r.current), best: Number(r.best), todayDone: r.today_done === true };
}

export function realApi(): Api {
  const sb = getSupabase();

  return {
    async getPuzzle(date): Promise<PuzzleResponse> {
      const { data, error } = await sb.rpc("get_puzzle", { p_date: date });
      if (error) fail(error);
      const r = data as Row;
      return { date: r.date, puzzle: (r.puzzle as PublicPuzzle | null) ?? null };
    },

    async listDates(): Promise<DateList> {
      const { data, error } = await sb.rpc("list_puzzle_dates");
      if (error) fail(error);
      const r = data as Row;
      return { dates: (r.dates as string[]) ?? [], latest: r.latest ?? null, today: r.today };
    },

    async checkGrid(date, cells, durationSec, code): Promise<CheckResult> {
      const { data, error } = await sb.rpc("check_grid", {
        p_date: date,
        p_cells: cells,
        p_duration_sec: durationSec,
        ...withCode(code),
      });
      if (error) fail(error);
      return mapCheck(data as Row);
    },

    async revealCell(date, cell, code): Promise<string> {
      const { data, error } = await sb.rpc("reveal_cell", { p_date: date, p_cell: cell, ...withCode(code) });
      if (error) fail(error);
      return String(data);
    },

    async createBook(items: SyncItem[]): Promise<BookSync> {
      const { data, error } = await sb.rpc("create_book", { p_items: items });
      if (error) fail(error);
      return mapBook(data as Row);
    },

    async syncResults(code: string, items: SyncItem[]): Promise<BookSync> {
      const { data, error } = await sb.rpc("sync_results", { p_code: code, p_items: items });
      if (error) fail(error);
      return mapBook(data as Row);
    },

    async rotateCode(code: string): Promise<string> {
      const { data, error } = await sb.rpc("rotate_code", { p_code: code });
      if (error) fail(error);
      return String(data);
    },

    async deleteBook(code: string): Promise<void> {
      const { error } = await sb.rpc("delete_book", { p_code: code });
      if (error) fail(error);
    },

    async openPuzzle(date: string, code: string): Promise<OpenResult> {
      const { data, error } = await sb.rpc("open_puzzle", { p_date: date, p_code: code });
      if (error) fail(error);
      const r = data as Row;
      return { opened: r.opened === true, named: r.named === true };
    },

    async getRanking(date: string | null, code: string | null): Promise<Ranking> {
      const { data, error } = await sb.rpc("get_ranking", { p_date: date, ...withCode(code) });
      if (error) fail(error);
      return mapRanking(data as Row);
    },

    async setRankingName(code: string, name: string | null): Promise<string | null> {
      const { data, error } = await sb.rpc("set_ranking_name", { p_code: code, p_name: name });
      if (error) fail(error);
      return data === null || data === undefined ? null : String(data);
    },

    async getStreakRanking(game, code): Promise<StreakRanking> {
      const { data, error } = await sb.rpc("streak_ranking", { p_game: game, ...withCode(code) });
      if (error) fail(error);
      return mapStreak(data as Row);
    },

    nanpure: nanpureApi(sb),
  };
}

function nanpureApi(sb: ReturnType<typeof getSupabase>): NanpureApi {
  return {
    async get(date): Promise<NanpureResponse> {
      const { data, error } = await sb.rpc("nanpure_get_puzzle", { p_date: date });
      if (error) fail(error);
      const r = data as Row;
      const p = (r.puzzle as Row | null) ?? null;
      return { date: r.date, puzzle: p ? { date: p.date, givens: p.givens, level: Number(p.level) } : null };
    },

    async listDates(): Promise<NanpureDateList> {
      const { data, error } = await sb.rpc("nanpure_list_dates");
      if (error) fail(error);
      const r = data as Row;
      const levels: Record<string, number> = {};
      for (const [d, lv] of Object.entries((r.levels as Row) ?? {})) levels[d] = Number(lv);
      return { dates: (r.dates as string[]) ?? [], levels, latest: r.latest ?? null, today: r.today };
    },

    async check(date, cells, durationSec, code): Promise<CheckResult> {
      const { data, error } = await sb.rpc("nanpure_check", { p_date: date, p_cells: cells, p_duration_sec: durationSec, ...withCode(code) });
      if (error) fail(error);
      return mapCheck(data as Row);
    },

    async hint(date, cells, code): Promise<NanpureHintCheck> {
      const { data, error } = await sb.rpc("nanpure_hint", { p_date: date, p_cells: cells, ...withCode(code) });
      if (error) fail(error);
      const r = data as Row;
      return { mask: r.mask, wrong: Number(r.wrong), hints: r.hints === null || r.hints === undefined ? null : Number(r.hints) };
    },

    async sync(code, items): Promise<BookSync> {
      const { data, error } = await sb.rpc("nanpure_sync", { p_code: code, p_items: items });
      if (error) fail(error);
      return mapBook(data as Row);
    },

    async open(date, code): Promise<OpenResult> {
      const { data, error } = await sb.rpc("nanpure_open", { p_date: date, p_code: code });
      if (error) fail(error);
      const r = data as Row;
      return { opened: r.opened === true, named: r.named === true };
    },

    async ranking(date, code): Promise<Ranking> {
      const { data, error } = await sb.rpc("nanpure_ranking", { p_date: date, ...withCode(code) });
      if (error) fail(error);
      return mapRanking(data as Row);
    },
  };
}
