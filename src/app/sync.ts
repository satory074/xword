// 端末保存 ⇔ 記録帳（引き継ぎコード）の同期。
// サーバーが再採点して確定した行で、端末の結果一覧を置き換える（入力途中はローカルのまま）。
// コードが無効（BAD_CODE）になったら連携だけ外す。端末の記録は消さない。
import { errorKey } from "../lib/errors";
import { applyServerRows, clearLink, markSynced, readLink, readResults, unsyncedFor, writeLink } from "../lib/storage";
import type { AppDeps, BookSync, LocalResult, Link, SyncItem } from "../lib/types";
import { errorMessage, notify } from "./ui";

const toItem = ([date, r]: [string, LocalResult]): SyncItem => ({
  date,
  cells: r.cells,
  checks: r.checks,
  reveals: r.reveals,
  durationSec: r.durationSec,
  solvedAt: r.solvedAt,
});

/** 同期結果を端末へ反映し、連携を保存して返す。dates は今回送った日付（同期済みにする） */
function adopt(deps: AppDeps, res: BookSync, dates: string[]): Link {
  const link: Link = { bookId: res.bookId, code: res.code };
  writeLink(deps.storage, link);
  markSynced(deps.storage, link.bookId, dates);
  applyServerRows(deps.storage, link.bookId, res.solves);
  return link;
}

export const BAD_CODE_NOTICE = "引き継ぎコードが使えなくなったので、この端末の連携を外しました（端末の記録は残っています）";

/** 連携中なら未同期分だけ送って取り込む。未連携・コード無効なら null。通信エラーは投げる */
export async function syncWithServer(deps: AppDeps): Promise<Link | null> {
  const link = readLink(deps.storage);
  if (!link) return null;
  const pending = unsyncedFor(deps.storage, link.bookId);
  try {
    const res = await deps.api.syncResults(link.code, pending.map(toItem));
    return adopt(deps, res, pending.map(([d]) => d));
  } catch (e) {
    if (errorKey(e) !== "BAD_CODE") throw e;
    clearLink(deps.storage);
    notify(BAD_CODE_NOTICE, { error: true });
    return null;
  }
}

/** 各ページの起動時に呼ぶ。同期に失敗しても連携は保ったまま進む */
export async function syncOnBoot(deps: AppDeps): Promise<Link | null> {
  try {
    return await syncWithServer(deps);
  } catch (e) {
    notify(`記録の同期に失敗しました: ${errorMessage(e)}`, { error: true });
    return readLink(deps.storage);
  }
}

/** 新しい記録帳を作って端末の記録を全部預け、コードを受け取る */
export async function issueCode(deps: AppDeps): Promise<Link> {
  const all = Object.entries(readResults(deps.storage));
  const res = await deps.api.createBook(all.map(toItem));
  return adopt(deps, res, all.map(([d]) => d));
}

/** 入力されたコードの記録帳へ、この端末の記録を合流させる（誤ったコードは BAD_CODE を投げる） */
export async function linkWithCode(deps: AppDeps, code: string): Promise<Link> {
  const all = Object.entries(readResults(deps.storage));
  const res = await deps.api.syncResults(code, all.map(toItem));
  return adopt(deps, res, all.map(([d]) => d));
}
