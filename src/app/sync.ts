// 端末保存 ⇔ 記録帳（引き継ぎコード）の同期。ゲームごとに別の RPC・別の端末キーで同期する。
// サーバーが再採点して確定した行で、端末の結果一覧を置き換える（入力途中はローカルのまま）。
// コードが無効（BAD_CODE）になったら連携だけ外す。端末の記録は消さない。
// 順序: クロスワード（記録帳の作成・コードの確認を兼ねる）→ ナンプレ。ナンプレが BAD_CODE 以外で失敗しても連携は保ち、
// 端末の記録は未同期のまま残る（次に開いたときに送り直す）。
import { errorKey } from "../lib/errors";
import type { GameKey } from "../lib/routes";
import { applyServerRows, clearLink, markSynced, NANPURE_RESULTS_KEY, readLink, readResults, RESULTS_KEY, unsyncedFor, writeLink } from "../lib/storage";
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

/** ゲームの結果の端末キー */
export const RESULTS_KEYS: Record<GameKey, string> = { crossword: RESULTS_KEY, nanpure: NANPURE_RESULTS_KEY };

/** 同期結果を端末へ反映し、連携を保存して返す。dates は今回送った日付（同期済みにする） */
function adopt(deps: AppDeps, res: BookSync, dates: string[], game: GameKey): Link {
  const link: Link = { bookId: res.bookId, code: res.code };
  writeLink(deps.storage, link);
  markSynced(deps.storage, link.bookId, dates, RESULTS_KEYS[game]);
  applyServerRows(deps.storage, link.bookId, res.solves, RESULTS_KEYS[game]);
  return link;
}

const callSync = (deps: AppDeps, game: GameKey, code: string, items: SyncItem[]): Promise<BookSync> =>
  game === "crossword" ? deps.api.syncResults(code, items) : deps.api.nanpure.sync(code, items);

export const BAD_CODE_NOTICE = "引き継ぎコードが使えなくなったので、この端末の連携を外しました（端末の記録は残っています）";

/** 連携中なら、各ゲームの未同期分だけ送って取り込む。未連携・コード無効なら null。通信エラーは投げる */
export async function syncWithServer(deps: AppDeps, games: GameKey[] = ["crossword"]): Promise<Link | null> {
  let link = readLink(deps.storage);
  if (!link) return null;
  for (const game of games) {
    const pending = unsyncedFor(deps.storage, link.bookId, RESULTS_KEYS[game]);
    try {
      const res = await callSync(deps, game, link.code, pending.map(toItem));
      link = adopt(deps, res, pending.map(([d]) => d), game);
    } catch (e) {
      if (errorKey(e) !== "BAD_CODE") throw e;
      clearLink(deps.storage);
      notify(BAD_CODE_NOTICE, { error: true });
      return null;
    }
  }
  return link;
}

/** 各ページの起動時に呼ぶ（games はそのページが記録を出すゲーム）。同期に失敗しても連携は保ったまま進む */
export async function syncOnBoot(deps: AppDeps, games: GameKey[] = ["crossword"]): Promise<Link | null> {
  try {
    return await syncWithServer(deps, games);
  } catch (e) {
    notify(`記録の同期に失敗しました: ${errorMessage(e)}`, { error: true });
    return readLink(deps.storage);
  }
}

/** 発行・連携の直後に、ナンプレの記録を全部預ける。失敗しても連携は保つ（未同期のまま残り、次に開いたときに送り直す） */
async function pushNanpureAll(deps: AppDeps, link: Link): Promise<Link> {
  const all = Object.entries(readResults(deps.storage, NANPURE_RESULTS_KEY));
  try {
    return adopt(deps, await deps.api.nanpure.sync(link.code, all.map(toItem)), all.map(([d]) => d), "nanpure");
  } catch (e) {
    notify(`ナンプレの記録の同期に失敗しました（次に開いたときにもう一度送ります）: ${errorMessage(e)}`, { error: true });
    return link;
  }
}

/** 新しい記録帳を作って端末の記録を全部預け、コードを受け取る */
export async function issueCode(deps: AppDeps): Promise<Link> {
  const all = Object.entries(readResults(deps.storage));
  const res = await deps.api.createBook(all.map(toItem));
  return pushNanpureAll(deps, adopt(deps, res, all.map(([d]) => d), "crossword"));
}

/** 入力されたコードの記録帳へ、この端末の記録を合流させる（誤ったコードは BAD_CODE を投げる） */
export async function linkWithCode(deps: AppDeps, code: string): Promise<Link> {
  const all = Object.entries(readResults(deps.storage));
  const res = await deps.api.syncResults(code, all.map(toItem));
  return pushNanpureAll(deps, adopt(deps, res, all.map(([d]) => d), "crossword"));
}
