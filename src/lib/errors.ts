// RPC が RAISE EXCEPTION で投げるエラーキー → 日本語メッセージ。
// キーは supabase/migrations/002_rpc.sql・003_reveal_cell.sql・005_transfer_code.sql・006_ranking.sql・007_nanpure.sql・
// 008_streak_ranking.sql と同期を保つこと。
const MESSAGES: Record<string, string> = {
  PUZZLE_NOT_AVAILABLE: "その日の問題はまだ公開されていません",
  PUZZLE_NOT_FOUND: "問題が見つかりません",
  INVALID_CELLS: "入力の形式が不正です（ページを再読み込みしてください）",
  INVALID_CELL: "そのマスにはヒントを出せません",
  CHECK_LIMIT: "この問題の答え合わせ回数が上限に達しました",
  TOO_MANY_ITEMS: "同期する件数が多すぎます",
  BAD_CODE: "引き継ぎコードが正しくありません",
  BUSY: "混み合っています。時間をおいてもう一度お試しください",
  BAD_NAME: "名前は、ひらがな・カタカナ・漢字・英数字・「ー」の 1〜12 文字にしてください（空白・記号は使えません）",
  NG_NAME: "その名前は使えません。別の名前にしてください",
  BAD_GAME: "ゲームの指定が正しくありません（ページを再読み込みしてください）",
};

function findKey(raw: string): string | null {
  for (const key of Object.keys(MESSAGES)) if (raw.includes(key)) return key;
  return null;
}

/** 日本語化したメッセージと、元のエラーキーを両方持つ（画面は message、分岐は key で行う） */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly key: string | null,
  ) {
    super(message);
  }
}

/** 生のエラー文字列 → ApiError（未知のキーは原文つきの汎用メッセージ） */
export function toApiError(raw: string): ApiError {
  const key = findKey(raw);
  return new ApiError(key ? MESSAGES[key]! : `エラーが発生しました: ${raw}`, key);
}

export function errorKey(e: unknown): string | null {
  if (e instanceof ApiError) return e.key;
  return findKey(e instanceof Error ? e.message : String(e));
}
