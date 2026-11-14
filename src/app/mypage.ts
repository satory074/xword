// マイページ: 記録の統計と、端末の引き継ぎ（引き継ぎコード。メール・名前は使わない）。
// コードは記録帳を読み書きできる鍵。既定では伏せて表示する。
// 作り直し・連携解除・削除は確認ダイアログ（ui.ts の confirmAction）で、何が起きるかを書いてから実行する。
import { jstDateKey } from "../lib/date";
import { errorKey } from "../lib/errors";
import { clearLink, readResults, writeLink } from "../lib/storage";
import { computeStats } from "../lib/stats";
import type { AppDeps, Link } from "../lib/types";
import { BAD_CODE_NOTICE, issueCode, linkWithCode, syncOnBoot } from "./sync";
import { confirmAction, errorMessage, esc, notify, type ConfirmOptions } from "./ui";

/** 表示用に 4 文字ごとに区切る（正規化はサーバーだけが行う） */
export const fmtCode = (code: string): string => code.replace(/(.{4})(?=.)/g, "$1-");

interface View {
  link: Link | null;
  shown: boolean;
  busy: boolean;
}

/** 取り消せない・影響の大きい操作の確認文 */
const CONFIRM: Record<"rotate" | "unlink" | "delete", ConfirmOptions> = {
  rotate: {
    title: "コードを作り直しますか？",
    body: "新しいコードを発行し、今のコードは使えなくなります。ほかの端末では新しいコードを入力し直してください。",
    ok: "作り直す",
  },
  unlink: {
    title: "この端末の連携を外しますか？",
    body: "この端末の記録は残ります。コードを控えていれば、いつでも入力して戻せます。",
    ok: "外す",
  },
  delete: {
    title: "サーバーの記録を削除しますか？",
    body: "記録帳をサーバーから削除し、このコードは使えなくなります。取り消せません。この端末の記録は残ります。",
    ok: "削除する",
    danger: true,
  },
};

export async function boot(root: HTMLElement, deps: AppDeps): Promise<void> {
  const v: View = { link: await syncOnBoot(deps), shown: false, busy: false };
  const render = () => {
    root.innerHTML = pageHtml(deps, v);
  };
  render();

  root.addEventListener("click", (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>("[data-action]");
    if (t && !v.busy) void act(t.dataset.action ?? "");
  });
  // コード入力のフォームだけを受ける（ほかのフォームの submit を横取りしない）
  root.addEventListener("submit", (ev) => {
    const form = ev.target as HTMLElement;
    if (form.dataset.role !== "enter") return;
    ev.preventDefault();
    if (!v.busy) void act("enter", root.querySelector<HTMLInputElement>('[name="code"]')?.value ?? "");
  });

  async function act(action: string, value = ""): Promise<void> {
    v.busy = true;
    try {
      const link = v.link;
      if (action === "issue") {
        v.link = await issueCode(deps);
        v.shown = true;
        notify("コードを発行しました。控えておいてください");
      } else if (action === "enter") {
        if (!value.trim()) {
          notify("コードを入力してください", { error: true });
        } else {
          v.link = await linkWithCode(deps, value);
          v.shown = false;
          notify("引き継ぎました");
        }
      } else if (!link) {
        // 以下は連携中の操作
      } else if (action === "toggle") {
        v.shown = !v.shown;
      } else if (action === "copy") {
        try {
          await navigator.clipboard.writeText(fmtCode(link.code));
          notify("コードをコピーしました");
        } catch {
          v.shown = true;
          notify("コピーできませんでした。表示したコードを書き写してください", { error: true });
        }
      } else if (action === "rotate" && (await confirmAction(CONFIRM.rotate))) {
        v.link = { bookId: link.bookId, code: await deps.api.rotateCode(link.code) };
        writeLink(deps.storage, v.link);
        v.shown = true;
        notify("新しいコードにしました。ほかの端末では入力し直してください");
      } else if (action === "unlink" && (await confirmAction(CONFIRM.unlink))) {
        clearLink(deps.storage);
        v.link = null;
        notify("この端末の連携を外しました。コードがあればいつでも戻せます");
      } else if (action === "delete" && (await confirmAction(CONFIRM.delete))) {
        await deps.api.deleteBook(link.code);
        clearLink(deps.storage);
        v.link = null;
        notify("サーバーの記録を削除しました。この端末の記録は残っています");
      }
    } catch (e) {
      if (action !== "enter" && errorKey(e) === "BAD_CODE") {
        // 別の端末で作り直された・削除された
        clearLink(deps.storage);
        v.link = null;
        notify(BAD_CODE_NOTICE, { error: true });
      } else {
        notify(errorMessage(e), { error: true });
      }
    } finally {
      v.busy = false;
      render();
      // 描き直すと押したボタンが消えてフォーカスが迷子になるので、同じ操作のボタン（無ければ見出し）へ戻す
      const again = root.querySelector<HTMLElement>(`[data-action="${action}"]`) ?? root.querySelector<HTMLElement>('[data-role="transfer"] h2');
      if (action !== "enter" && document.activeElement === document.body) again?.focus();
    }
  }
}

function pageHtml(deps: AppDeps, v: View): string {
  const results = readResults(deps.storage);
  const stats = computeStats(
    Object.entries(results).map(([date, r]) => ({ date, solved: r.solved, reveals: r.reveals })),
    jstDateKey(deps.now()),
  );
  const tile = (label: string, value: number) =>
    `<div class="stat-tile"><dt class="stat-label">${label}</dt><dd class="stat-value tnum">${value}<span class="stat-unit">日</span></dd></div>`;
  return `<div class="mypage">
    <h1>マイページ</h1>
    <p class="muted">${v.link ? "記録はこの端末と、引き継ぎコードの記録帳（サーバー）にあります。" : "記録はこの端末だけにあります。"}</p>
    <div class="streak-hero card">
      <p class="streak-label">いまの連続</p>
      <p class="streak-value tnum">${stats.currentStreak}<span class="stat-unit">日</span></p>
      <p class="muted">${stats.currentStreak > 0 ? "過去の問題を解いても、抜けた日を埋められます" : "今日の問題を解くと 1 日目"}</p>
    </div>
    <dl class="stat-grid">
      ${tile("完答した日", stats.solved)}
      ${tile("ヒントなしで完答", stats.clean)}
      ${tile("最長の連続", stats.maxStreak)}
      ${tile("挑戦した日", stats.played)}
    </dl>
    <section class="card pad transfer" data-role="transfer" aria-labelledby="xw-transfer-title">
      <h2 id="xw-transfer-title" tabindex="-1">端末の引き継ぎ</h2>
      ${v.link ? linkedHtml(v.link, v) : unlinkedHtml()}
    </section>
  </div>`;
}

function linkedHtml(link: Link, v: View): string {
  return `
    <p class="muted">引き継ぎコード</p>
    <p class="transfer-code tnum" data-role="code">${v.shown ? esc(fmtCode(link.code)) : "••••-••••-••••-••••"}</p>
    <div class="play-actions">
      <button type="button" class="btn btn-sm" data-action="toggle" aria-pressed="${v.shown}">コードを表示</button>
      <button type="button" class="btn btn-sm" data-action="copy">コピー</button>
    </div>
    <ul class="transfer-notes">
      <li>別の端末のマイページでこのコードを入力すると、同じ記録を使えます。</li>
      <li>コードを知っている人は誰でもこの記録を読み書きできます。人に見せないでください。</li>
      <li>この端末の記録が消えても、コードがあれば戻せます。スクリーンショットやパスワード管理アプリに控えてください。</li>
    </ul>
    <div class="play-actions">
      <button type="button" class="btn btn-sm" data-action="rotate">コードを作り直す…</button>
      <button type="button" class="btn btn-sm" data-action="unlink">この端末の連携を外す…</button>
      <button type="button" class="btn btn-sm btn-danger" data-action="delete">サーバーの記録を削除…</button>
    </div>`;
}

function unlinkedHtml(): string {
  return `
    <p>コードを発行すると、この端末の記録をサーバーに預けて、別の端末へ引き継げます。メールアドレスや名前は要りません。</p>
    <div class="play-actions">
      <button type="button" class="btn btn-primary" data-action="issue">記録を預けてコードを発行</button>
    </div>
    <form class="transfer-enter" data-role="enter">
      <label for="xw-code">発行済みのコードで引き継ぐ</label>
      <p id="xw-code-hint" class="muted">16 文字の英数字。区切りの「-」はあってもなくても構いません。</p>
      <div class="transfer-row">
        <input id="xw-code" name="code" class="transfer-input tnum" placeholder="XXXX-XXXX-XXXX-XXXX" aria-describedby="xw-code-hint"
          autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40" enterkeyhint="go" />
        <button class="btn" type="submit">引き継ぐ</button>
      </div>
    </form>`;
}
