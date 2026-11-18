// URL の決まり（純関数。DOM 禁止）。
// 2026-11 にサイトの入口（/xword/）を「今日の 2 問」にし、クロスワードは /xword/crossword/ へ移した。
// それ以前に共有された /xword/?d=YYYY-MM-DD はクロスワードの問題を指すので、入口が転送する。

export type GameKey = "crossword" | "nanpure";

/**
 * 入口に来た古い URL の転送先（base からの相対パス）。転送しないなら null。
 * `?d=` が付いていれば、クエリとハッシュをそのまま付けてクロスワードの盤面へ（日付の検査は転送先がする）
 */
export function legacyTarget(search: string, hash = ""): string | null {
  return new URLSearchParams(search).has("d") ? `crossword${search}${hash}` : null;
}
