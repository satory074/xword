// マイページ: 記録の統計と、端末の引き継ぎ（引き継ぎコード。メール・名前は使わない）。
// コードは記録帳を読み書きできる鍵。既定では伏せて表示し、作り直し・連携解除・削除は 2 回押しで確定する。
import { jstDateKey } from "../lib/date";
import { errorKey } from "../lib/errors";
import { clearLink, readResults, writeLink } from "../lib/storage";
import { computeStats } from "../lib/stats";
import type { AppDeps, Link } from "../lib/types";
import { mountHeader } from "./header";
import { BAD_CODE_NOTICE, issueCode, linkWithCode, syncOnBoot } from "./sync";
import { errorMessage, esc, showToast } from "./ui";

/** 表示用に 4 文字ごとに区切る（正規化はサーバーだけが行う） */
export const fmtCode = (code: string): string => code.replace(/(.{4})(?=.)/g, "$1-");

type Armed = "rotate" | "unlink" | "delete" | null;

interface View {
  link: Link | null;
  shown: boolean;
  /** 2 回押しの 1 回目を押した操作 */
  armed: Armed;
  busy: boolean;
}

export async function boot(root: HTMLElement, header: HTMLElement, deps: AppDeps): Promise<void> {
  mountHeader(header, "mypage");
  const v: View = { link: await syncOnBoot(deps), shown: false, armed: null, busy: false };
  const render = () => {
    root.innerHTML = pageHtml(deps, v);
  };
  render();

  root.addEventListener("click", (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>("[data-action]");
    if (t && !v.busy) void act(t.dataset.action ?? "");
  });
  root.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (!v.busy) void act("enter", root.querySelector<HTMLInputElement>('[name="code"]')?.value ?? "");
  });

  /** 2 回押し: 1 回目は構えるだけ（ボタンの文言が変わる）。2 回目で true */
  const confirmed = (armed: Armed, action: Exclude<Armed, null>): boolean => {
    if (armed === action) return true;
    v.armed = action;
    return false;
  };

  async function act(action: string, value = ""): Promise<void> {
    const armed = v.armed;
    v.armed = null;
    v.busy = true;
    try {
      const link = v.link;
      if (action === "issue") {
        v.link = await issueCode(deps);
        v.shown = true;
        showToast("コードを発行しました。控えておいてください");
      } else if (action === "enter") {
        if (!value.trim()) {
          showToast("コードを入力してください", true);
        } else {
          v.link = await linkWithCode(deps, value);
          v.shown = false;
          showToast("引き継ぎました");
        }
      } else if (!link) {
        // 以下は連携中の操作
      } else if (action === "toggle") {
        v.shown = !v.shown;
      } else if (action === "copy") {
        try {
          await navigator.clipboard.writeText(fmtCode(link.code));
          showToast("コードをコピーしました");
        } catch {
          v.shown = true;
          showToast("コピーできませんでした。表示したコードを書き写してください", true);
        }
      } else if (action === "rotate" && confirmed(armed, "rotate")) {
        v.link = { bookId: link.bookId, code: await deps.api.rotateCode(link.code) };
        writeLink(deps.storage, v.link);
        v.shown = true;
        showToast("新しいコードにしました。ほかの端末では入力し直してください");
      } else if (action === "unlink" && confirmed(armed, "unlink")) {
        clearLink(deps.storage);
        v.link = null;
        showToast("この端末の連携を外しました。コードがあればいつでも戻せます");
      } else if (action === "delete" && confirmed(armed, "delete")) {
        await deps.api.deleteBook(link.code);
        clearLink(deps.storage);
        v.link = null;
        showToast("サーバーの記録を削除しました。この端末の記録は残っています");
      }
    } catch (e) {
      if (action !== "enter" && errorKey(e) === "BAD_CODE") {
        // 別の端末で作り直された・削除された
        clearLink(deps.storage);
        v.link = null;
        showToast(BAD_CODE_NOTICE, true);
      } else {
        showToast(errorMessage(e), true);
      }
    } finally {
      v.busy = false;
      render();
    }
  }
}

function pageHtml(deps: AppDeps, v: View): string {
  const results = readResults(deps.storage);
  const stats = computeStats(
    Object.entries(results).map(([date, r]) => ({ date, solved: r.solved, reveals: r.reveals })),
    jstDateKey(deps.now()),
  );
  const tile = (label: string, value: number, unit: string) =>
    `<div class="stat-tile"><div class="stat-value tnum">${value}<span class="stat-unit">${unit}</span></div><div class="stat-label">${label}</div></div>`;
  return `<div class="mypage">
    <h1>マイページ</h1>
    <p class="muted">${v.link ? "記録はこの端末と、引き継ぎコードの記録帳（サーバー）にあります。" : "記録はこの端末だけにあります。"}</p>
    <div class="stat-grid">
      ${tile("完答した日", stats.solved, "日")}
      ${tile("ヒントなしで完答", stats.clean, "日")}
      ${tile("現在の連続", stats.currentStreak, "日")}
      ${tile("最長の連続", stats.maxStreak, "日")}
      ${tile("挑戦した日", stats.played, "日")}
    </div>
    <section class="card pad transfer" data-role="transfer">
      <h2>端末の引き継ぎ</h2>
      ${v.link ? linkedHtml(v.link, v) : unlinkedHtml()}
    </section>
  </div>`;
}

function linkedHtml(link: Link, v: View): string {
  const btn = (action: Exclude<Armed, null>, label: string, armedLabel: string, extra = "") =>
    `<button class="btn btn-sm${extra}" data-action="${action}">${v.armed === action ? armedLabel : label}</button>`;
  return `
    <p class="muted">引き継ぎコード</p>
    <p class="transfer-code tnum" data-role="code">${v.shown ? esc(fmtCode(link.code)) : "••••-••••-••••-••••"}</p>
    <div class="play-actions">
      <button class="btn btn-sm" data-action="toggle">${v.shown ? "隠す" : "表示"}</button>
      <button class="btn btn-sm" data-action="copy">コピー</button>
    </div>
    <ul class="transfer-notes">
      <li>別の端末のマイページでこのコードを入力すると、同じ記録を使えます。</li>
      <li>コードを知っている人は誰でもこの記録を読み書きできます。人に見せないでください。</li>
      <li>この端末の記録が消えても、コードがあれば戻せます。スクリーンショットやパスワード管理アプリに控えてください。</li>
    </ul>
    <div class="play-actions">
      ${btn("rotate", "コードを作り直す", "もう一度押すと作り直します（古いコードは使えなくなります）")}
      ${btn("unlink", "この端末の連携を外す", "もう一度押すと外します（コードを控えていますか？）")}
      ${btn("delete", "サーバーの記録を削除", "もう一度押すとサーバーの記録を削除します", " btn-danger")}
    </div>`;
}

function unlinkedHtml(): string {
  return `
    <p>コードを発行すると、この端末の記録をサーバーに預けて、別の端末へ引き継げます。メールアドレスや名前は要りません。</p>
    <div class="play-actions">
      <button class="btn btn-primary" data-action="issue">記録を預けてコードを発行</button>
    </div>
    <form class="transfer-enter" data-role="enter">
      <label class="muted" for="xw-code">発行済みのコードがあるとき</label>
      <div class="transfer-row">
        <input id="xw-code" name="code" class="transfer-input tnum" placeholder="XXXX-XXXX-XXXX-XXXX"
          autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40" />
        <button class="btn" type="submit">引き継ぐ</button>
      </div>
    </form>`;
}
