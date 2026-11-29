// DOM 層の共有ヘルパー。lib（純ロジック）はここから import してよいが逆は禁止。
// window.* の新しめの API（dialog・popover・visualViewport 等）は、jsdom や古いブラウザで無いことがあるので必ず有無を確かめて使う。
import type { KV } from "../lib/types";

// Astro ビルド時は import.meta.env.BASE_URL（末尾スラッシュ付き）、tsx/jsdom 実行時は "/"
export const BASE: string =
  (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";

/** 内部リンク（base path 付与）。path は先頭スラッシュなしで渡す */
export function link(path: string): string {
  return BASE.endsWith("/") ? BASE + path : `${BASE}/${path}`;
}

export function esc(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function renderErrorPanel(root: HTMLElement, msg: string): void {
  root.innerHTML = `<pre class="error-panel">${esc(msg)}</pre>`;
}

/**
 * 花丸（完答の印）。線は Layout.astro の <symbol id="xw-hanamaru">（src/lib/hanamaru.ts）を参照する。
 * 飾りなので読み上げない（完答は必ず文字でも書く）。線の太さ・色・描く動きは CSS（.hanamaru）が決める
 */
export function hanamaruSvg(cls = ""): string {
  return `<svg class="hanamaru${cls ? ` ${cls}` : ""}" viewBox="0 0 100 100" aria-hidden="true" focusable="false"><use href="#xw-hanamaru"></use></svg>`;
}

/** 完成した盤面に花丸を重ねる（飾り。押せない・読み上げない）。いま解けたときだけ赤ペンで描く動きを付ける */
export function stampHanamaru(host: HTMLElement | null, draw: boolean): void {
  if (!host) return;
  host.querySelector(".solved-stamp")?.remove();
  host.insertAdjacentHTML("beforeend", `<div class="solved-stamp" aria-hidden="true">${hanamaruSvg(draw ? "hanamaru-board is-drawing" : "hanamaru-board")}</div>`);
}

// ---- 通知 ----
// 読み上げはページ読み込み時からある #xw-live（polite）/ #xw-alert（assertive）に書く。見た目のトーストは .toasts に出す。
// Layout.astro が置くが、domtest の DOM には無いので無ければ作る。

function region(id: string, role: "status" | "alert"): HTMLElement {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement("div");
    el.id = id;
    el.className = "visually-hidden";
    el.setAttribute("role", role);
    document.body.appendChild(el);
  }
  return el;
}

function toastRegion(): HTMLElement {
  let el = document.querySelector<HTMLElement>(".toasts");
  if (!el) {
    el = document.createElement("div");
    el.className = "toasts";
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", "通知");
    document.body.appendChild(el);
  }
  return el;
}

/**
 * スクリーンリーダーに読み上げる（見た目には出さない）。同じ文言を続けて読ませるため、一度空にしてから書く。
 * urgent は通信失敗など、すぐ知らせるべきものだけ
 */
export function announce(msg: string, urgent = false): void {
  const el = urgent ? region("xw-alert", "alert") : region("xw-live", "status");
  el.textContent = "";
  setTimeout(() => {
    el.textContent = msg;
  }, 50);
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 結果の通知（トースト＋読み上げ）。情報は 6 秒で消え、エラーは ✕ で閉じるまで残す。
 * トーストにしか出ない情報を作らないこと（答え合わせの結果などは画面の状態行にも出す）
 */
export function notify(msg: string, opts: { error?: boolean } = {}): void {
  const box = toastRegion();
  box.replaceChildren();
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = null;
  const t = document.createElement("div");
  t.className = "toast" + (opts.error ? " toast-error" : "");
  const text = document.createElement("span");
  text.textContent = msg;
  t.appendChild(text);
  if (opts.error) {
    const close = document.createElement("button");
    close.type = "button";
    close.className = "toast-close";
    close.setAttribute("aria-label", "閉じる");
    close.textContent = "✕";
    close.addEventListener("click", () => t.remove());
    t.appendChild(close);
  } else {
    toastTimer = setTimeout(() => t.remove(), 6000);
  }
  box.appendChild(t);
  announce(msg, opts.error === true);
}

// ---- dialog / popover（無い環境では属性の切り替えで代用）----

export function openDialog(d: HTMLDialogElement): void {
  if (typeof d.showModal === "function") {
    if (!d.open) d.showModal();
  } else {
    d.setAttribute("open", "");
  }
}

export function closeDialog(d: HTMLDialogElement, returnValue = ""): void {
  if (typeof d.close === "function") {
    if (d.open) d.close(returnValue);
  } else {
    d.removeAttribute("open");
  }
}

export interface ConfirmOptions {
  title: string;
  body: string;
  ok: string;
  danger?: boolean;
}

/**
 * 確認ダイアログ（取り消せない・影響の大きい操作の前だけに使う）。押されたら true、やめる・Esc なら false。
 * ダイアログは body 直下に 1 つだけ置く（ページが root を描き直しても消えない）
 */
export function confirmAction(o: ConfirmOptions): Promise<boolean> {
  let d = document.getElementById("xw-confirm") as HTMLDialogElement | null;
  if (!d) {
    d = document.createElement("dialog");
    d.id = "xw-confirm";
    d.className = "dialog";
    d.setAttribute("aria-labelledby", "xw-confirm-title");
    document.body.appendChild(d);
  }
  d.innerHTML = `<h2 id="xw-confirm-title">${esc(o.title)}</h2>
    <p>${esc(o.body)}</p>
    <div class="dialog-actions">
      <button type="button" class="btn" data-confirm="no">やめる</button>
      <button type="button" class="btn ${o.danger ? "btn-danger" : "btn-primary"}" data-confirm="yes">${esc(o.ok)}</button>
    </div>`;
  const dialog = d;
  return new Promise((resolve) => {
    const done = (yes: boolean) => {
      dialog.removeEventListener("click", onClick);
      dialog.removeEventListener("cancel", onCancel);
      closeDialog(dialog);
      resolve(yes);
    };
    const onClick = (ev: Event) => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-confirm]");
      if (b) done(b.dataset.confirm === "yes");
    };
    const onCancel = (ev: Event) => {
      ev.preventDefault();
      done(false);
    };
    dialog.addEventListener("click", onClick);
    dialog.addEventListener("cancel", onCancel);
    openDialog(dialog);
    // 既定のフォーカスは「やめる」（取り消せない操作をうっかり Enter で確定しない）
    dialog.querySelector<HTMLElement>('[data-confirm="no"]')?.focus();
  });
}

/** popover 属性が使えるか（iOS Safari は 18.3 から） */
export function supportsPopover(): boolean {
  return typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");
}

/** popover の開閉。使えない環境では hidden 属性で代用する（その場合 popover 属性は付けないこと） */
export function togglePopover(el: HTMLElement, force?: boolean): void {
  const p = el as HTMLElement & { togglePopover?: (force?: boolean) => boolean };
  if (supportsPopover() && el.hasAttribute("popover") && typeof p.togglePopover === "function") {
    p.togglePopover(force);
  } else {
    const show = force ?? el.hidden;
    el.hidden = !show;
  }
}

/** マウス等の精密ポインタがある端末（≒ PC）。jsdom は matchMedia が無いので false */
export function finePointer(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

/** localStorage の KV 実装。使えない環境（プライベートモード等）では黙ってメモリにフォールバック */
export function localKV(): KV {
  const mem = new Map<string, string>();
  const ok = (): boolean => {
    try {
      return typeof localStorage !== "undefined";
    } catch {
      return false;
    }
  };
  return {
    get(key) {
      try {
        if (ok()) return localStorage.getItem(key);
      } catch {
        /* fall through */
      }
      return mem.get(key) ?? null;
    },
    set(key, value) {
      mem.set(key, value);
      try {
        if (ok()) localStorage.setItem(key, value);
      } catch {
        /* 容量超過・プライベートモードでも動作は続ける */
      }
    },
    remove(key) {
      mem.delete(key);
      try {
        if (ok()) localStorage.removeItem(key);
      } catch {
        /* ignore */
      }
    },
  };
}
