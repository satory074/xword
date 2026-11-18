// ゲームごとの違い（過去の問題・ランキング・入口のページが使う）。盤面ページはゲームごとに別のモジュール。
import { LEVEL_NAME, type Level } from "../lib/nanpure/level";
import type { GameKey } from "../lib/routes";
import type { AppDeps, DateList, Ranking } from "../lib/types";
import { RESULTS_KEYS } from "./sync";

export interface GameDef {
  key: GameKey;
  label: string;
  resultsKey: string;
  listDates(deps: AppDeps): Promise<DateList & { levels?: Record<string, number> }>;
  ranking(deps: AppDeps, date: string | null, code: string | null): Promise<Ranking>;
  /** 一覧で日付の横に添える文字（ナンプレは段階名） */
  dateTag(levels: Record<string, number> | undefined, date: string): string;
}

export const CROSSWORD: GameDef = {
  key: "crossword",
  label: "クロスワード",
  resultsKey: RESULTS_KEYS.crossword,
  listDates: (deps) => deps.api.listDates(),
  ranking: (deps, date, code) => deps.api.getRanking(date, code),
  dateTag: () => "",
};

export const NANPURE: GameDef = {
  key: "nanpure",
  label: "ナンプレ",
  resultsKey: RESULTS_KEYS.nanpure,
  listDates: (deps) => deps.api.nanpure.listDates(),
  ranking: (deps, date, code) => deps.api.nanpure.ranking(date, code),
  dateTag: (levels, date) => {
    const lv = levels?.[date] as Level | undefined;
    return lv && LEVEL_NAME[lv] ? LEVEL_NAME[lv] : "";
  },
};
