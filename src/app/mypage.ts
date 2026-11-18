// マイページ: 記録の統計と、端末の引き継ぎ（引き継ぎコード。メールは使わない）と、ランキングの名前（任意。連携中だけ）。
// コードは記録帳を読み書きできる鍵。既定では伏せて表示する。
// 作り直し・連携解除・削除・名前を消す は確認ダイアログ（ui.ts の confirmAction）で、何が起きるかを書いてから実行する。
// 名前の検査（文字の種類・長さ・NG 語）はサーバーだけが行う。こちらは送って、返ってきた正規化済みの名前を出す。
import { jstDateKey } from "../lib/date";
import { errorKey } from "../lib/errors";
import { clearLink, NANPURE_RESULTS_KEY, readResults, RESULTS_KEY, writeLink } from "../lib/storage";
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
  /** ランキングの名前（null = 未参加）。nameStatus が ready のときだけ意味がある */
  name: string | null;
  nameStatus: "loading" | "ready" | "error";
  /** 送信して拒否された入力（描き直しても消さない） */
  nameDraft: string;
}

/** 取り消せない・影響の大きい操作の確認文 */
const CONFIRM: Record<"rotate" | "unlink" | "delete" | "nameRemove", ConfirmOptions> = {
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
  nameRemove: {
    title: "ランキングの名前を消しますか？",
    body: "過去の日も含めて、ランキングから外れます。記録は残るので、名前を付け直せばまた載ります。",
    ok: "消す",
  },
};

export async function boot(root: HTMLElement, deps: AppDeps): Promise<void> {
  const v: View = { link: await syncOnBoot(deps, ["crossword", "nanpure"]), shown: false, busy: false, name: null, nameStatus: "loading", nameDraft: "" };
  const render = () => {
    root.innerHTML = pageHtml(deps, v);
  };
  render();
  await loadName();
  render();

  /** 連携中なら今の名前をサーバーに聞く（get_ranking の me.name） */
  async function loadName(): Promise<void> {
    const link = v.link;
    v.nameStatus = "loading";
    if (!link) return;
    try {
      v.name = (await deps.api.getRanking(null, link.code)).me?.name ?? null;
      v.nameStatus = "ready";
    } catch (e) {
      v.nameStatus = "error";
      if (errorKey(e) === "BAD_CODE" && v.link?.code === link.code) {
        clearLink(deps.storage);
        v.link = null;
        notify(BAD_CODE_NOTICE, { error: true });
      }
    }
  }

  root.addEventListener("click", (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>("[data-action]");
    if (t && !v.busy) void act(t.dataset.action ?? "");
  });
  // コード入力と名前のフォームだけを受ける（ほかのフォームの submit を横取りしない）。
  // 送信ボタンには data-action を付けない（click と submit で二重に動かさない）
  root.addEventListener("submit", (ev) => {
    const role = (ev.target as HTMLElement).dataset.role;
    if (role !== "enter" && role !== "name-form") return;
    ev.preventDefault();
    if (v.busy) return;
    if (role === "enter") void act("enter", root.querySelector<HTMLInputElement>('[name="code"]')?.value ?? "");
    else void act("name-set", root.querySelector<HTMLInputElement>('[name="rankname"]')?.value ?? "");
  });

  async function act(action: string, value = ""): Promise<void> {
    v.busy = true;
    try {
      const link = v.link;
      if (action === "issue") {
        v.link = await issueCode(deps);
        v.shown = true;
        v.name = null; // 新しい記録帳には名前が無い
        v.nameStatus = "ready";
        notify("コードを発行しました。控えておいてください");
      } else if (action === "enter") {
        if (!value.trim()) {
          notify("コードを入力してください", { error: true });
        } else {
          v.link = await linkWithCode(deps, value);
          v.shown = false;
          await loadName();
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
      } else if (action === "name-set") {
        v.nameDraft = value;
        if (!value.trim()) {
          notify("名前を入力してください", { error: true });
        } else {
          v.name = await deps.api.setRankingName(link.code, value);
          v.nameStatus = "ready";
          v.nameDraft = "";
          notify(v.name ? `ランキングの名前を「${v.name}」にしました` : "ランキングの名前を消しました");
        }
      } else if (action === "name-remove" && (await confirmAction(CONFIRM.nameRemove))) {
        v.name = await deps.api.setRankingName(link.code, null);
        v.nameStatus = "ready";
        notify("ランキングの名前を消しました。ランキングには載りません");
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
      // 描き直すと押したボタンが消えてフォーカスが迷子になるので、同じ操作のボタン（無ければ見出し）へ戻す。
      // 名前の送信は入力欄へ（拒否されたら直してもう一度送れるように）
      const again =
        action === "name-set"
          ? root.querySelector<HTMLElement>('[name="rankname"]')
          : (root.querySelector<HTMLElement>(`[data-action="${action}"]`) ?? root.querySelector<HTMLElement>('[data-role="transfer"] h2'));
      if (action !== "enter" && document.activeElement === document.body) again?.focus();
    }
  }
}

/** ゲーム 1 つ分の連続日数と統計（記録はゲームごと） */
function statsHtml(deps: AppDeps, game: "crossword" | "nanpure"): string {
  const results = readResults(deps.storage, game === "crossword" ? RESULTS_KEY : NANPURE_RESULTS_KEY);
  const stats = computeStats(
    Object.entries(results).map(([date, r]) => ({ date, solved: r.solved, reveals: r.reveals })),
    jstDateKey(deps.now()),
  );
  const tile = (label: string, value: number) =>
    `<div class="stat-tile"><dt class="stat-label">${label}</dt><dd class="stat-value tnum">${value}<span class="stat-unit">日</span></dd></div>`;
  const label = game === "crossword" ? "クロスワード" : "ナンプレ";
  return `<section class="stats-game" data-game="${game}" aria-labelledby="xw-stats-${game}">
    <h2 id="xw-stats-${game}">${label}</h2>
    <div class="streak-hero card">
      <p class="streak-label">いまの連続</p>
      <p class="streak-value tnum" data-role="streak-${game}">${stats.currentStreak}<span class="stat-unit">日</span></p>
      <p class="muted">${stats.currentStreak > 0 ? "過去の問題を解いても、抜けた日を埋められます" : "今日の問題を解くと 1 日目"}</p>
    </div>
    <dl class="stat-grid">
      ${tile("完答した日", stats.solved)}
      ${tile("ヒントなしで完答", stats.clean)}
      ${tile("最長の連続", stats.maxStreak)}
      ${tile("挑戦した日", stats.played)}
    </dl>
  </section>`;
}

function pageHtml(deps: AppDeps, v: View): string {
  return `<div class="mypage">
    <h1>マイページ</h1>
    <p class="muted">${v.link ? "記録はこの端末と、引き継ぎコードの記録帳（サーバー）にあります。" : "記録はこの端末だけにあります。"}</p>
    <div class="stats-games">${statsHtml(deps, "crossword")}${statsHtml(deps, "nanpure")}</div>
    <section class="card pad transfer" data-role="transfer" aria-labelledby="xw-transfer-title">
      <h2 id="xw-transfer-title" tabindex="-1">端末の引き継ぎ</h2>
      ${v.link ? linkedHtml(v.link, v) : unlinkedHtml()}
    </section>
    ${v.link ? rankingNameHtml(v) : ""}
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
      <li>別の端末のマイページでこのコードを入力すると、同じ記録を使えます（クロスワードとナンプレの両方）。</li>
      <li>コードを知っている人は誰でもこの記録を読み書きできます。人に見せないでください。</li>
      <li>この端末の記録が消えても、コードがあれば戻せます。スクリーンショットやパスワード管理アプリに控えてください。</li>
    </ul>
    <div class="play-actions">
      <button type="button" class="btn btn-sm" data-action="rotate">コードを作り直す…</button>
      <button type="button" class="btn btn-sm" data-action="unlink">この端末の連携を外す…</button>
      <button type="button" class="btn btn-sm btn-danger" data-action="delete">サーバーの記録を削除…</button>
    </div>`;
}

/** ランキングの名前（連携中だけ）。名前を付ける＝参加。何が公開されるかをここに書く */
function rankingNameHtml(v: View): string {
  const current =
    v.nameStatus === "loading"
      ? `<p class="muted">読み込み中…</p>`
      : v.nameStatus === "error"
        ? `<p class="muted">今の名前を読み込めませんでした。</p>`
        : v.name
          ? `<p>今の名前: <b class="rank-name-current" data-role="rank-name">${esc(v.name)}</b></p>`
          : `<p data-role="rank-name-none">まだ名前がありません（ランキングに載りません）。</p>`;
  const named = v.nameStatus === "ready" && v.name !== null;
  return `<section class="card pad rank-name" data-role="ranking-name" aria-labelledby="xw-rankname-title">
    <h2 id="xw-rankname-title">ランキングの名前</h2>
    ${current}
    <form class="transfer-enter" data-role="name-form">
      <label for="xw-rankname">${named ? "名前を変える" : "名前を付けてランキングに参加する"}</label>
      <p id="xw-rankname-hint" class="muted">ひらがな・カタカナ・漢字・英数字・「ー」の 1〜12 文字。</p>
      <div class="transfer-row">
        <input id="xw-rankname" name="rankname" class="rank-name-input" value="${esc(v.nameDraft)}" aria-describedby="xw-rankname-hint"
          autocomplete="off" spellcheck="false" maxlength="40" enterkeyhint="done" />
        <button class="btn" type="submit">${named ? "変える" : "参加する"}</button>
      </div>
    </form>
    <ul class="transfer-notes">
      <li>名前はクロスワードとナンプレのランキングで共通です。ランキングは誰でも見られます。載るのは、名前・タイム・ヒント数・答え合わせ回数・解いた時刻です。</li>
      <li>載るのは、その日のうちに、連携した端末で問題を開いてから解いた記録です。タイムは最初に開いた時刻から完成までをサーバーが測り、一時停止しても止まりません。</li>
      <li>名前を変えると過去の日の表示も新しい名前になり、消すと全部の日から外れます。名前を付ける前に解いた日の記録も載ります。</li>
      <li>同じ名前の人がいることがあります。</li>
    </ul>
    ${named ? `<div class="play-actions"><button type="button" class="btn btn-sm" data-action="name-remove">名前を消してランキングから外れる…</button></div>` : ""}
  </section>`;
}

function unlinkedHtml(): string {
  return `
    <p>コードを発行すると、この端末の記録をサーバーに預けて、別の端末へ引き継げます。メールアドレスや名前は要りません。名前を付ければランキングにも参加できます（任意）。</p>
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
