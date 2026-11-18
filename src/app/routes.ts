// ゲームごとのページへのリンク（base path 付き）。末尾スラッシュなし＋`?d=` の形に揃える
// （GitHub Pages が `/xword/crossword/ranking` → `.../ranking/` に転送するときクエリは残る）。
import type { GameKey } from "../lib/routes";
import { link } from "./ui";

export type { GameKey };

/** 盤面（date が null なら今日） */
export const puzzleHref = (g: GameKey, date: string | null = null): string => (date ? `${link(g)}?d=${date}` : link(g));

export const archiveHref = (g: GameKey): string => link(`${g}/archive`);

/** ランキング（date が null なら今日） */
export const rankingHref = (g: GameKey, date: string | null = null): string =>
  date ? `${link(`${g}/ranking`)}?d=${date}` : link(`${g}/ranking`);

/** 共有テキストに載せる、そのゲームの入口の絶対 URL */
export const shareUrl = (g: GameKey): string => `${window.location.origin}${link(`${g}/`)}`;
