// 盤面ページの、引き継ぎコード付きのサーバー呼び出し（クロスワードとナンプレで共通）。
import { errorKey } from "../lib/errors";
import { clearLink } from "../lib/storage";
import type { AppDeps, Link } from "../lib/types";
import { BAD_CODE_NOTICE } from "./sync";
import { notify } from "./ui";

/**
 * 連携中ならコード付きで呼ぶ。コードが無効（BAD_CODE）なら連携を外し（holder.link も null にする）、コードなしで 1 回だけやり直す
 * （答え合わせ・ヒントは記録帳がなくても使えるべき。端末の記録は消さない）
 */
export async function withLink<T>(deps: AppDeps, holder: { link: Link | null }, call: (code: string | null) => Promise<T>): Promise<T> {
  const code = holder.link?.code ?? null;
  try {
    return await call(code);
  } catch (e) {
    if (!code || errorKey(e) !== "BAD_CODE") throw e;
    clearLink(deps.storage);
    holder.link = null;
    notify(BAD_CODE_NOTICE, { error: true });
    return await call(null);
  }
}

/** BAD_CODE を受けたら連携だけ外す（応答を待たない呼び出し用。端末の記録は消さない） */
export function dropLinkIfBad(deps: AppDeps, holder: { link: Link | null }, code: string, e: unknown): void {
  if (errorKey(e) !== "BAD_CODE" || holder.link?.code !== code) return;
  clearLink(deps.storage);
  holder.link = null;
  notify(BAD_CODE_NOTICE, { error: true });
}
