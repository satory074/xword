// 共通ヘッダー: ブランドとナビ。ログイン機能は持たない（記録の引き継ぎはマイページのコードで行う）。
import { link } from "./ui";

export type PageKey = "today" | "archive" | "mypage";

const NAV: { key: PageKey; label: string; path: string }[] = [
  { key: "today", label: "今日の問題", path: "" },
  { key: "archive", label: "過去の問題", path: "archive" },
  { key: "mypage", label: "マイページ", path: "mypage" },
];

export function mountHeader(el: HTMLElement, active: PageKey): void {
  const nav = NAV.map(
    (n) => `<a href="${link(n.path)}"${n.key === active ? ' class="is-active"' : ""}>${n.label}</a>`,
  ).join("");
  el.innerHTML = `
    <div class="header-inner">
      <a class="brand" href="${link("")}">x<span class="brand-accent">word</span></a>
      <nav class="header-nav">${nav}</nav>
    </div>`;
}
