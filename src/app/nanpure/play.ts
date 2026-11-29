// ナンプレの盤面部品。毎日の問題（daily）と紙の問題（paper）で同じものを使い、モードで答え合わせ・ヒント・記録の有無を切り替える。
//   毎日: 解答はサーバーだけ。答え合わせは api.nanpure.check、ヒントは押すたびに api.nanpure.hint で盤面を確かめてから
//         端末で次の技法を探す（src/lib/nanpure/hint.ts。3 段）。記録・同期・ランキングの対象
//   紙:   答え合わせ・ヒントは無い。「完成を確かめる」は全部埋まっていてルール違反が無いかだけを見る。端末に 1 問だけ保存
// 入力は「マスを選んでから数字」。数字パッドは常に出し、スマホで OS のキーボードは出さない（マスは input ではない）。
// 盤面は role="grid" と roving tabindex（カーソルのマスだけ tabindex=0）。マスは buildGrid で 1 回だけ作り、renderGrid は差分だけ書く。
import { fmtDateJa, fmtDuration, fmtRemaining, msUntilNextJstMidnight } from "../../lib/date";
import { errorKey } from "../../lib/errors";
import {
  bit,
  boardString,
  boxNumberName,
  boxOf,
  CELLS,
  colOf,
  conflicts,
  digitCounts,
  digitsOf,
  isComplete,
  PEERS,
  rowOf,
} from "../../lib/nanpure/board";
import { hintStage1, hintStage2, hintStage3, planHint, type HintPlan } from "../../lib/nanpure/hint";
import { LEVEL_NAME, LEVEL_TECHS, type Level } from "../../lib/nanpure/level";
import { clearNanpureProgress, clearPaper, writeNanpureProgress, writePaper, type NanpureProgress } from "../../lib/nanpure/storage";
import { shareText } from "../../lib/share";
import { computeStats } from "../../lib/stats";
import { betterSolve, NANPURE_RESULTS_KEY, readResults, writeResult } from "../../lib/storage";
import type { AppDeps, Link, LocalResult, Ranking } from "../../lib/types";
import { renderRankPanel } from "../rankpanel";
import { archiveHref, puzzleHref, shareUrl } from "../routes";
import { dropLinkIfBad, withLink } from "../serverlink";
import { announce, closeDialog, confirmAction, errorMessage, esc, finePointer, notify, openDialog, stampHanamaru, supportsPopover, togglePopover } from "../ui";

export type PlayMode = "daily" | "paper";

export interface NanpureState {
  mode: PlayMode;
  /** 毎日の問題の日付（紙の問題は空文字） */
  date: string;
  isToday: boolean;
  level: Level | null;
  givens: number[];
  cells: number[];
  notes: number[];
  /** ヒントの 3 段目で数字を入れたマス（書き換えられない） */
  revealed: Set<number>;
  /** 直近の答え合わせ・ヒントの確認の正誤（'g' '1' '0' '_'）。数字を書き換えたマスは消える */
  mask: string[] | null;
  cursor: number;
  elapsedSec: number;
  checks: number;
  reveals: number;
  solved: boolean;
  solvedAt: string | null;
  link: Link | null;
  /** 紙の問題で、手がかりを入れている段階 */
  inputPhase: boolean;
}

/** 元に戻す・やり直すの 1 件（1 回の操作で変わったマスの、前と後） */
interface Change {
  i: number;
  field: "cells" | "notes";
  before: number;
  after: number;
}

const INTRO_KEY = "xword:nanpure:intro";
const TIMER_KEY = "xword:timer";

export class NanpureView {
  private timer: ReturnType<typeof setInterval> | null = null;
  private countdown: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private paused = false;
  private noteMode = false;
  private undoStack: Change[][] = [];
  private redoStack: Change[][] = [];
  /** 進行中のヒント（盤面の数字を書き換えると捨てる） */
  private hint: { plan: HintPlan; stage: 1 | 2 } | null = null;
  /** 状態行の文言。null なら盤面の状態から決める。盤面へ書き込むと null に戻る */
  private statusMsg: string | null = null;
  private cellEls: HTMLElement[] = [];
  private digitEls: HTMLElement[] = [];
  private noteEls: HTMLElement[][] = [];
  private gridEl!: HTMLElement;
  /** root・window のイベントは 1 回だけ付ける（render を呼び直しても重ねない） */
  private bound = false;

  constructor(
    private root: HTMLElement,
    private s: NanpureState,
    private deps: AppDeps,
  ) {}

  // ---- 描画 ----

  render(): void {
    const s = this.s;
    const daily = s.mode === "daily";
    const title = daily ? `${esc(fmtDateJa(s.date))}のナンプレ` : "紙のナンプレ";
    const level = s.level ? `<span class="np-level" data-role="level">${LEVEL_NAME[s.level]}</span>` : "";
    this.root.innerHTML = `
      <div class="play np-play" data-role="play">
        <div class="play-bar">
          <h1 class="play-title">${title}${level}</h1>
          <div class="play-meta">
            ${daily ? `<a class="new-puzzle-link" data-role="new-puzzle" href="${puzzleHref("nanpure")}" hidden>新しい問題 →</a>` : ""}
            <button type="button" class="timer-btn tnum" data-action="pause" aria-label="タイマーを一時停止">
              <span class="timer" data-role="timer">${fmtDuration(s.elapsedSec)}</span><span class="timer-icon" aria-hidden="true">⏸</span>
            </button>
            <button type="button" class="menu-btn" data-action="menu" aria-label="その他の操作" ${supportsPopover() ? `popovertarget="xw-menu"` : `aria-expanded="false" aria-controls="xw-menu"`}>⋯</button>
            <div class="menu" id="xw-menu" data-role="menu" ${supportsPopover() ? "popover" : "hidden"}></div>
          </div>
        </div>
        ${daily ? `<p class="rank-clock-note" id="xw-rank-clock" data-role="rank-clock-note" hidden>ランキング参加中：一時停止しても、ランキングの時計は止まりません</p>` : ""}
        ${this.introHtml()}
        <div class="play-main np-main" data-role="play-main">
          <div class="np-board" data-role="board">
            <div class="np-grid" role="grid" aria-label="ナンプレの盤面" aria-describedby="np-grid-help" data-role="grid"></div>
            <p id="np-grid-help" class="visually-hidden">矢印でマスを移動し、数字キーで入れます。Space でメモとの切り替え、Backspace で消します。</p>
            <div class="np-side">
              <div class="np-pad" role="group" aria-label="数字の入力" data-role="pad">${this.padHtml()}</div>
              <div class="board-tools" data-role="tools">
                <p class="board-status" data-role="status"></p>
                <div class="tool-buttons" data-role="tool-buttons"></div>
              </div>
              <section class="np-hint card pad" data-role="hint" aria-live="polite" hidden></section>
              <div data-role="result"></div>
            </div>
          </div>
          <div class="pause-cover" data-role="pause-cover" hidden>
            <p>一時停止中</p>
            ${daily ? `<p class="muted" data-role="rank-clock-pause" hidden>ランキングの時計は止まりません</p>` : ""}
            <button type="button" class="btn btn-primary" data-action="pause">再開する</button>
          </div>
        </div>
      </div>
      ${this.helpDialogHtml()}`;
    this.gridEl = this.root.querySelector<HTMLElement>('[data-role="grid"]')!;
    this.renderMenu();
    this.root.querySelector('[data-role="menu"]')?.addEventListener("beforetoggle", (ev) => {
      if ((ev as Event & { newState?: string }).newState === "open") this.positionMenu();
    });
    this.applyTimerVisibility();
    this.buildGrid();
    this.bind();
    this.refresh();
    this.fitBoard();
    if (s.solved) this.renderSolved(false);
    else {
      if (!s.inputPhase) this.startTimer();
      if (finePointer()) this.focusCursor();
    }
  }

  private padHtml(): string {
    const digits = Array.from(
      { length: 9 },
      (_, k) =>
        `<button type="button" class="np-pad-digit" data-action="digit" data-digit="${k + 1}"><span class="np-pad-d">${k + 1}</span><span class="np-pad-left tnum" data-role="left-${k + 1}" aria-hidden="true"></span><span class="visually-hidden" data-role="left-sr-${k + 1}"></span></button>`,
    ).join("");
    return `<div class="np-digits">${digits}</div>
      <div class="np-pad-tools">
        <button type="button" class="np-tool" data-action="note-mode" aria-pressed="false">メモ</button>
        <button type="button" class="np-tool" data-action="erase">消す</button>
        <button type="button" class="np-tool" data-action="undo" aria-label="元に戻す">↶ 戻す</button>
        <button type="button" class="np-tool" data-action="redo" aria-label="やり直す">↷ やり直す</button>
      </div>`;
  }

  /** 81 マスを 1 回だけ作る（行の要素に role="row"）。手がかり・ブロックの境目のクラスはここで付ける */
  private buildGrid(): void {
    let html = "";
    for (let r = 0; r < 9; r++) {
      html += `<div class="np-row" role="row">`;
      for (let c = 0; c < 9; c++) {
        const i = r * 9 + c;
        const cls = ["np-cell", c % 3 === 2 && c < 8 ? "bx-r" : "", r % 3 === 2 && r < 8 ? "bx-b" : ""].filter(Boolean).join(" ");
        const notes = Array.from({ length: 9 }, () => "<span></span>").join("");
        html += `<div class="${cls}" role="gridcell" data-cell="${i}" tabindex="-1" style="--d:${r + c}"><span class="np-digit"></span><span class="np-notes" aria-hidden="true">${notes}</span></div>`;
      }
      html += `</div>`;
    }
    this.gridEl.innerHTML = html;
    this.cellEls = [...this.gridEl.querySelectorAll<HTMLElement>("[data-cell]")];
    this.digitEls = this.cellEls.map((el) => el.querySelector<HTMLElement>(".np-digit")!);
    this.noteEls = this.cellEls.map((el) => [...el.querySelectorAll<HTMLElement>(".np-notes span")]);
  }

  /** 盤面の差分だけ書く（クラス・数字・メモ・読み上げ名・tabindex） */
  private renderGrid(): void {
    const s = this.s;
    const bad = conflicts(s.cells);
    const cur = s.cursor;
    const curDigit = s.cells[cur]!;
    const hintCells = new Set<number>();
    const elimCells = new Set<number>();
    if (this.hint?.stage === 2) {
      const st2 = hintStage2(this.hint.plan);
      st2.cells.forEach((i) => hintCells.add(i));
      st2.elim.forEach((i) => elimCells.add(i));
    }
    for (let i = 0; i < CELLS; i++) {
      const el = this.cellEls[i]!;
      const d = s.cells[i]!;
      const given = s.givens[i]! > 0;
      const wrong = s.mask?.[i] === "0";
      const flags: Record<string, boolean> = {
        "is-given": given,
        "is-cursor": i === cur,
        "is-peer": i !== cur && (rowOf(i) === rowOf(cur) || colOf(i) === colOf(cur) || boxOf(i) === boxOf(cur)),
        "is-same": d > 0 && i !== cur && d === curDigit,
        "is-conflict": bad.has(i),
        "is-wrong": wrong,
        "is-revealed": s.revealed.has(i),
        "is-hint": hintCells.has(i),
        "is-elim": elimCells.has(i),
        "is-solved": s.solved,
      };
      for (const [k, v] of Object.entries(flags)) if (el.classList.contains(k) !== v) el.classList.toggle(k, v);
      const text = d ? String(d) : "";
      if (this.digitEls[i]!.textContent !== text) this.digitEls[i]!.textContent = text;
      const notes = d ? 0 : s.notes[i]!;
      for (let k = 0; k < 9; k++) {
        const t = notes & bit(k + 1) ? String(k + 1) : "";
        const span = this.noteEls[i]![k]!;
        if (span.textContent !== t) span.textContent = t;
        // 同じ数字を強調するとき、メモの中の同じ数字も目立たせる
        const hl = !!t && curDigit === k + 1;
        if (span.classList.contains("is-same") !== hl) span.classList.toggle("is-same", hl);
      }
      const tab = i === cur ? "0" : "-1";
      if (el.getAttribute("tabindex") !== tab) el.setAttribute("tabindex", tab);
      const sel = String(i === cur);
      if (el.getAttribute("aria-selected") !== sel) el.setAttribute("aria-selected", sel);
      const label = this.cellLabel(i, given, bad.has(i), wrong);
      if (el.getAttribute("aria-label") !== label) el.setAttribute("aria-label", label);
    }
  }

  private cellLabel(i: number, given: boolean, conflict: boolean, wrong: boolean): string {
    const s = this.s;
    const d = s.cells[i]!;
    const parts = [`${rowOf(i) + 1} 行 ${colOf(i) + 1} 列`, boxNumberName(i)];
    if (d) parts.push(given ? `${d}、問題の数字` : String(d));
    else {
      parts.push("空欄");
      if (s.notes[i]) parts.push(`メモ ${digitsOf(s.notes[i]!).join("・")}`);
    }
    if (conflict) parts.push("同じ数字が重複");
    if (wrong) parts.push("間違い");
    if (s.revealed.has(i)) parts.push("ヒント");
    return parts.join("、");
  }

  /** 数字パッド: 残りの個数（9 個置き終えた数字は薄く）、メモの切り替え、戻す・やり直すの可否 */
  private renderPad(): void {
    const counts = digitCounts(this.s.cells);
    for (let d = 1; d <= 9; d++) {
      const left = Math.max(0, 9 - counts[d]!);
      const btn = this.root.querySelector<HTMLElement>(`[data-action="digit"][data-digit="${d}"]`);
      if (!btn) continue;
      btn.classList.toggle("is-done", left === 0);
      const vis = this.root.querySelector<HTMLElement>(`[data-role="left-${d}"]`)!;
      const sr = this.root.querySelector<HTMLElement>(`[data-role="left-sr-${d}"]`)!;
      if (vis.textContent !== String(left)) vis.textContent = String(left);
      const t = `、残り ${left}`;
      if (sr.textContent !== t) sr.textContent = t;
    }
    const pad = this.root.querySelector<HTMLElement>('[data-role="pad"]');
    pad?.classList.toggle("is-note", this.noteMode);
    this.root.querySelector<HTMLElement>('[data-action="note-mode"]')?.setAttribute("aria-pressed", String(this.noteMode));
    this.root.querySelector<HTMLButtonElement>('[data-action="undo"]')!.disabled = this.undoStack.length === 0;
    this.root.querySelector<HTMLButtonElement>('[data-action="redo"]')!.disabled = this.redoStack.length === 0;
    // 紙の問題で手がかりを入れている間は、メモは使わない
    this.root.querySelector<HTMLButtonElement>('[data-action="note-mode"]')!.disabled = this.s.inputPhase;
  }

  /** 状態行と、答え合わせ・ヒント・解き始めるのボタン */
  private renderTools(): void {
    const s = this.s;
    const box = this.root.querySelector<HTMLElement>('[data-role="tool-buttons"]');
    if (!box) return;
    const allFilled = s.cells.every((d) => d > 0);
    let html: string;
    if (s.mode === "paper" && s.inputPhase) {
      html = `<button type="button" class="btn btn-primary" data-action="start">解き始める</button>`;
    } else if (s.mode === "paper") {
      html = `<button type="button" class="btn btn-primary" data-action="check">完成を確かめる</button>`;
    } else {
      const label = this.hint ? `次のヒント（${this.hint.stage + 1}/3）` : "ヒント";
      html = `<button type="button" class="btn" data-action="hint" aria-describedby="np-hint-note">${label}</button>
        <button type="button" class="btn btn-primary" data-action="check">答え合わせ</button>
        <span id="np-hint-note" class="visually-hidden">押した回数は記録と共有文に残ります</span>`;
    }
    if (box.dataset.html !== html) {
      box.innerHTML = html;
      box.dataset.html = html;
    }
    const el = this.root.querySelector<HTMLElement>('[data-role="status"]')!;
    const auto = s.inputPhase
      ? "紙の問題の数字を入れて、「解き始める」を押してください"
      : allFilled && !s.solved
        ? s.mode === "paper"
          ? "全部埋まりました。完成を確かめられます"
          : "全部埋まりました。答え合わせできます"
        : "";
    const msg = this.statusMsg ?? auto;
    if (el.textContent !== msg) el.textContent = msg;
    this.root.querySelector<HTMLElement>('[data-action="check"]')?.classList.toggle("is-ready", allFilled && !s.solved && this.statusMsg === null);
  }

  /** ヒントの欄（1・2 段目の文言。3 段目は数字を入れて状態行に出す） */
  private renderHint(): void {
    const box = this.root.querySelector<HTMLElement>('[data-role="hint"]');
    if (!box) return;
    if (!this.hint) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    const { plan, stage } = this.hint;
    box.hidden = false;
    if (stage === 1) {
      box.innerHTML = `<p class="np-hint-stage">ヒント 1/3</p><p>${esc(hintStage1(plan))}</p>`;
      return;
    }
    const st = hintStage2(plan);
    const [lit, framed] = st.legend;
    box.innerHTML = `<p class="np-hint-stage">ヒント 2/3</p><p>${esc(st.text)}</p>
      <p class="muted np-hint-legend"><span><span class="np-key is-hint"></span>${esc(lit)}</span>${
        framed && st.elim.length ? `<span><span class="np-key is-elim"></span>${esc(framed)}</span>` : ""
      }</p>`;
  }

  private refresh(): void {
    this.renderGrid();
    this.renderPad();
    this.renderTools();
    this.renderHint();
  }

  private setStatus(msg: string): void {
    this.statusMsg = msg;
    this.renderTools();
    announce(msg);
  }

  /** マスの大きさを、見えている高さに収まるように決める（幅の上限は CSS の 100cqi） */
  private fitBoard(): void {
    const play = this.root.querySelector<HTMLElement>('[data-role="play"]');
    const side = this.root.querySelector<HTMLElement>(".np-side");
    if (!play || !side) return;
    const sideBelow = side.offsetTop > this.gridEl.offsetTop + 10; // 1 カラム（数字パッドが盤面の下）
    const pad = this.root.querySelector<HTMLElement>('[data-role="pad"]');
    const chrome = (sideBelow ? (pad?.offsetHeight ?? 0) + 64 : 0) + 24;
    const v = `${Math.max(28, Math.floor((window.innerHeight - chrome) / 9))}px`;
    if (play.style.getPropertyValue("--np-cell-h") !== v) play.style.setProperty("--np-cell-h", v);
  }

  // ---- 初めての案内・メニュー・遊び方 ----

  private introHtml(): string {
    if (this.s.solved || this.deps.storage.get(INTRO_KEY) === "done") return "";
    return `<aside class="intro card" data-role="intro" aria-label="はじめての方へ">
      <p><b>はじめての方へ</b>　9×9 のマスに 1〜9 を入れます。どの行・列・3×3 のブロックにも、同じ数字は 1 つずつです。マスを選んでから、下の数字を押してください。</p>
      <div class="intro-actions">
        <button type="button" class="btn btn-sm" data-action="help">遊び方を見る</button>
        <button type="button" class="btn btn-sm btn-ghost" data-action="intro-close">閉じる</button>
      </div>
    </aside>`;
  }

  private closeIntro(): void {
    this.deps.storage.set(INTRO_KEY, "done");
    this.root.querySelector('[data-role="intro"]')?.remove();
    this.fitBoard();
  }

  private renderMenu(): void {
    const menu = this.root.querySelector<HTMLElement>('[data-role="menu"]');
    if (!menu) return;
    const timerHidden = this.deps.storage.get(TIMER_KEY) === "hidden";
    const paper = this.s.mode === "paper";
    menu.innerHTML = `
      <button type="button" class="menu-item" data-action="toggle-timer">${timerHidden ? "タイマーを表示する" : "タイマーを隠す"}</button>
      <button type="button" class="menu-item" data-action="help">遊び方</button>
      <button type="button" class="menu-item menu-danger" data-action="clear"${this.s.solved || this.s.inputPhase ? " disabled" : ""}>入力を消す…</button>
      ${paper ? `<button type="button" class="menu-item menu-danger" data-action="new-paper">別の問題を入れる…</button>` : ""}`;
  }

  private positionMenu(): void {
    const menu = this.root.querySelector<HTMLElement>('[data-role="menu"]');
    const btn = this.root.querySelector<HTMLElement>('[data-action="menu"]');
    if (!menu || !btn) return;
    const r = btn.getBoundingClientRect();
    menu.style.top = `${Math.round(r.bottom + 4)}px`;
    menu.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
  }

  private toggleMenu(force?: boolean, fromKeyboard = false): void {
    const menu = this.root.querySelector<HTMLElement>('[data-role="menu"]');
    const btn = this.root.querySelector<HTMLElement>('[data-action="menu"]');
    if (!menu || !btn) return;
    const isOpen = supportsPopover() ? menu.matches(":popover-open") : !menu.hidden;
    const open = force ?? !isOpen;
    if (open === isOpen) return;
    if (open) this.positionMenu();
    togglePopover(menu, open);
    if (!supportsPopover()) btn.setAttribute("aria-expanded", String(open));
    if (open && fromKeyboard) menu.querySelector<HTMLElement>(".menu-item")?.focus();
  }

  private applyTimerVisibility(): void {
    const hide = this.deps.storage.get(TIMER_KEY) === "hidden";
    this.root.querySelector<HTMLElement>('[data-role="timer"]')?.toggleAttribute("hidden", hide);
  }

  private helpDialogHtml(): string {
    const daily = this.s.mode === "daily";
    const levels = ([1, 2, 3, 4] as Level[]).map((lv) => `<div><dt>${LEVEL_NAME[lv]}</dt><dd>${LEVEL_TECHS[lv]}</dd></div>`).join("");
    return `<dialog class="dialog" data-role="help-dialog" aria-labelledby="np-help-title">
    <h2 id="np-help-title">遊び方</h2>
    <ul class="help-list">
      <li>9×9 のマスに 1〜9 を入れます。どの行・列・3×3 のブロックにも、1〜9 が 1 つずつ入ります。</li>
      <li>マスを選んでから数字を押します。「メモ」を押すと、候補を小さく書けます（もう一度押すと戻ります）。数字を入れると、同じ行・列・ブロックのメモからその数字が消えます。</li>
      <li>同じ行・列・ブロックに同じ数字があると、その数字が赤くなり下線が付きます（答えと比べたわけではありません）。</li>
      ${
        daily
          ? `<li>毎日 0 時（日本時間）に新しい問題が出ます。曜日で難しさが変わります（月火 初級、水木 中級、金土 上級、日 難問）。どの問題も、当てずっぽうなしに理屈だけで解けます。</li>
      <li>「答え合わせ」で間違ったマスに印が付きます。全部埋めて答え合わせをすると完成です。回数は記録と共有文に残ります。</li>
      <li>「ヒント」は、次に数字が決まるマスへ向けて 3 段で教えます（使う技法と場所 → 関係するマス → 決まる数字）。押した回数が記録と共有文に残ります。間違った数字が入っていると、先にそれを知らせます（これも 1 回と数えます）。</li>
      <li>マイページで名前を付けるとランキングに載ります。ランキングのタイムは、今日の問題を最初に開いた時刻から完成までをサーバーが測ります。一時停止しても止まりません。</li>`
          : `<li>新聞や本のナンプレの数字を入れて、「解き始める」を押します。この問題は、この端末にだけ 1 問保存されます（記録・ランキングの対象外）。</li>
      <li>「完成を確かめる」は、全部埋まっていてルール違反が無いかを見ます。答えは登録されていないので、どのマスが違うかは分かりません。</li>`
      }
      <li>タイマーを押すと一時停止します（盤面は隠れます）。</li>
    </ul>
    ${daily ? `<h3>段階と使う技法</h3><dl class="help-keys np-levels">${levels}</dl>` : ""}
    <h3>キー操作（PC）</h3>
    <dl class="help-keys">
      <div><dt>1〜9</dt><dd>数字を入れる（Shift を押しながらでメモ）</dd></div>
      <div><dt>Space</dt><dd>メモとの切り替え</dd></div>
      <div><dt>Backspace・Delete・0</dt><dd>消す</dd></div>
      <div><dt>矢印</dt><dd>マスを移動</dd></div>
      <div><dt>Ctrl+Z・⌘+Z</dt><dd>元に戻す（Shift も押すとやり直す）</dd></div>
      ${daily ? `<div><dt>Ctrl+Enter・⌘+Enter</dt><dd>答え合わせ</dd></div>` : ""}
      <div><dt>Tab</dt><dd>盤面から出る</dd></div>
    </dl>
    <div class="dialog-actions">
      <button type="button" class="btn btn-primary" data-action="dialog-close">閉じる</button>
    </div>
  </dialog>`;
  }

  private openHelp(): void {
    if (this.root.querySelector('[data-role="intro"]')) this.closeIntro();
    const d = this.root.querySelector<HTMLDialogElement>('[data-role="help-dialog"]');
    if (d) openDialog(d);
  }

  private closeDialogs(): void {
    for (const d of this.root.querySelectorAll<HTMLDialogElement>("dialog")) closeDialog(d);
    if (finePointer() && !this.s.solved && !this.paused) this.focusCursor();
  }

  // ---- 一時停止 ----

  private togglePause(): void {
    if (this.s.solved) return;
    if (this.paused) this.resume();
    else this.pause();
  }

  private pause(): void {
    this.paused = true;
    this.stopTimer();
    this.save();
    this.setPausedUi(true);
    announce("一時停止しました");
  }

  private resume(): void {
    this.paused = false;
    this.setPausedUi(false);
    if (!this.s.inputPhase) this.startTimer();
    this.refresh();
    if (finePointer()) this.focusCursor();
    else this.root.querySelector<HTMLElement>('[data-action="pause"].timer-btn')?.focus();
  }

  private setPausedUi(paused: boolean): void {
    const main = this.root.querySelector<HTMLElement>('[data-role="play-main"]');
    main?.classList.toggle("is-paused", paused);
    this.root.querySelector<HTMLElement>('[data-role="board"]')?.toggleAttribute("inert", paused);
    const cover = this.root.querySelector<HTMLElement>('[data-role="pause-cover"]');
    if (cover) cover.hidden = !paused;
    const btn = this.root.querySelector<HTMLElement>(".timer-btn");
    btn?.setAttribute("aria-label", paused ? "タイマーを再開" : "タイマーを一時停止");
    const icon = this.root.querySelector<HTMLElement>(".timer-icon");
    if (icon) icon.textContent = paused ? "▶" : "⏸";
    if (paused) cover?.querySelector<HTMLElement>("button")?.focus();
  }

  // ---- 入力 ----

  private bind(): void {
    this.gridEl.addEventListener("keydown", (ev) => this.onKey(ev));
    if (this.bound) return;
    this.bound = true;
    const root = this.root;
    // 盤面・数字パッド・ボタンを押してもマスからフォーカスを奪わない（click はこの後も発火する）
    root.addEventListener("pointerdown", (ev) => {
      if ((ev.target as HTMLElement).closest('[data-cell],[data-role="pad"] button')) ev.preventDefault();
    });
    root.addEventListener("click", (ev) => {
      const target = ev.target as HTMLElement;
      const cell = target.closest<HTMLElement>("[data-cell]");
      if (cell) {
        this.moveTo(Number(cell.dataset.cell));
        this.focusCursor();
        return;
      }
      const btn = target.closest<HTMLElement>("[data-action]");
      const action = btn?.dataset.action;
      if (!action) return;
      if (btn?.closest('[data-role="menu"]')) this.toggleMenu(false);
      if (action === "menu" && !supportsPopover()) this.toggleMenu(undefined, (ev as MouseEvent).detail === 0);
      if (action === "digit") this.input(Number(btn!.dataset.digit), false);
      if (action === "note-mode") this.setNoteMode(!this.noteMode);
      if (action === "erase") this.erase();
      if (action === "undo") this.undo();
      if (action === "redo") this.redo();
      if (action === "pause") this.togglePause();
      if (action === "toggle-timer") {
        this.deps.storage.set(TIMER_KEY, this.deps.storage.get(TIMER_KEY) === "hidden" ? "shown" : "hidden");
        this.applyTimerVisibility();
        this.renderMenu();
      }
      if (action === "help") this.openHelp();
      if (action === "intro-close") this.closeIntro();
      if (action === "dialog-close") this.closeDialogs();
      if (action === "clear") void this.confirmClear();
      if (action === "check") void this.check();
      if (action === "hint") void this.requestHint();
      if (action === "start") this.startSolving();
      if (action === "new-paper") void this.confirmNewPaper();
      if (action === "share") void this.share();
      if (btn?.closest('[data-role="pad"]') && finePointer()) this.focusCursor();
    });
    window.addEventListener("resize", () => this.fitBoard());
  }

  private onKey(ev: KeyboardEvent): void {
    if (this.paused || this.s.solved) return;
    const k = ev.key;
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && (k === "z" || k === "Z")) {
      ev.preventDefault();
      if (ev.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && (k === "y" || k === "Y")) {
      ev.preventDefault();
      this.redo();
      return;
    }
    if (mod && k === "Enter") {
      ev.preventDefault();
      void this.check();
      return;
    }
    if (mod || ev.altKey) return;
    // Shift+数字は key が記号になるので code で読む（Shift はメモ）
    const m = /^(?:Digit|Numpad)([1-9])$/.exec(ev.code) ?? (/^[1-9]$/.test(k) ? [k, k] : null);
    if (m) {
      ev.preventDefault();
      this.input(Number(m[1]), ev.shiftKey);
      return;
    }
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (moves[k]) {
      ev.preventDefault();
      const [dr, dc] = moves[k]!;
      const r = Math.min(8, Math.max(0, rowOf(this.s.cursor) + dr));
      const c = Math.min(8, Math.max(0, colOf(this.s.cursor) + dc));
      this.moveTo(r * 9 + c);
      this.focusCursor();
      return;
    }
    if (k === "Backspace" || k === "Delete" || k === "0") {
      ev.preventDefault();
      this.erase();
      return;
    }
    if (k === " ") {
      ev.preventDefault();
      if (!this.s.inputPhase) this.setNoteMode(!this.noteMode);
      return;
    }
    if (k === "Escape") (document.activeElement as HTMLElement | null)?.blur();
  }

  private moveTo(i: number): void {
    if (i === this.s.cursor) return;
    this.s.cursor = i;
    this.renderGrid();
  }

  private focusCursor(): void {
    const el = this.cellEls[this.s.cursor];
    if (el && typeof el.focus === "function") el.focus({ preventScroll: true });
  }

  private setNoteMode(on: boolean): void {
    this.noteMode = on && !this.s.inputPhase;
    this.renderPad();
    announce(this.noteMode ? "メモで入力します" : "数字で入力します");
  }

  /** 変えられないマス（問題の数字・ヒントで入れた数字）。紙の問題で手がかりを入れている間は、どのマスも変えられる */
  private locked(i: number): boolean {
    if (this.s.inputPhase) return false;
    return this.s.givens[i]! > 0 || this.s.revealed.has(i);
  }

  /** 数字を入れる（note: メモとして書く）。1 回の操作を 1 件として元に戻せるようにする */
  private input(d: number, note: boolean): void {
    const s = this.s;
    if (s.solved || this.paused || this.busy) return;
    const i = s.cursor;
    if (this.locked(i)) {
      this.setStatus(s.revealed.has(i) ? "ヒントで入れた数字は変えられません" : "問題の数字は変えられません");
      return;
    }
    const changes: Change[] = [];
    if (s.inputPhase) {
      if (s.cells[i] === d) return;
      changes.push({ i, field: "cells", before: s.cells[i]!, after: d });
    } else if (note || this.noteMode) {
      if (s.cells[i]) {
        this.setStatus("数字が入っているマスにはメモを書けません");
        return;
      }
      changes.push({ i, field: "notes", before: s.notes[i]!, after: s.notes[i]! ^ bit(d) });
    } else {
      if (s.cells[i] === d) return;
      changes.push({ i, field: "cells", before: s.cells[i]!, after: d });
      if (s.notes[i]) changes.push({ i, field: "notes", before: s.notes[i]!, after: 0 });
      // 同じ行・列・ブロックのメモから、その数字を消す
      for (const j of PEERS[i]!) if (s.notes[j]! & bit(d)) changes.push({ i: j, field: "notes", before: s.notes[j]!, after: s.notes[j]! & ~bit(d) });
    }
    this.commit(changes);
  }

  private erase(): void {
    const s = this.s;
    if (s.solved || this.paused || this.busy) return;
    const i = s.cursor;
    if (this.locked(i)) return;
    if (s.cells[i]) this.commit([{ i, field: "cells", before: s.cells[i]!, after: 0 }]);
    else if (s.notes[i]) this.commit([{ i, field: "notes", before: s.notes[i]!, after: 0 }]);
  }

  private apply(changes: Change[], dir: "after" | "before"): boolean {
    const s = this.s;
    let digitChanged = false;
    for (const c of dir === "after" ? changes : [...changes].reverse()) {
      if (!s.inputPhase && (s.givens[c.i]! > 0 || s.revealed.has(c.i)) && c.field === "cells") continue; // 後からヒントで埋まったマス
      const v = c[dir];
      if (c.field === "cells") {
        if (s.cells[c.i] !== v) digitChanged = true;
        s.cells[c.i] = v;
        if (s.inputPhase) s.givens[c.i] = v;
        if (s.mask) s.mask[c.i] = "_";
      } else s.notes[c.i] = v;
    }
    return digitChanged;
  }

  private commit(changes: Change[]): void {
    if (!changes.length) return;
    this.undoStack.push(changes);
    if (this.undoStack.length > 500) this.undoStack.shift();
    this.redoStack = [];
    this.afterEdit(this.apply(changes, "after"));
  }

  private undo(): void {
    if (this.s.solved || this.paused) return;
    const changes = this.undoStack.pop();
    if (!changes) return;
    this.redoStack.push(changes);
    this.afterEdit(this.apply(changes, "before"));
    announce("元に戻しました");
  }

  private redo(): void {
    if (this.s.solved || this.paused) return;
    const changes = this.redoStack.pop();
    if (!changes) return;
    this.undoStack.push(changes);
    this.afterEdit(this.apply(changes, "after"));
    announce("やり直しました");
  }

  /** 盤面を書き換えた後。数字が変わったら進行中のヒントは捨てる（前提の盤面が変わった） */
  private afterEdit(digitChanged: boolean): void {
    if (digitChanged) this.hint = null;
    this.statusMsg = null;
    this.save();
    this.refresh();
  }

  private async confirmClear(): Promise<void> {
    if (this.s.solved || this.s.inputPhase) return;
    const ok = await confirmAction({
      title: "入力を消しますか？",
      body:
        this.s.mode === "daily"
          ? "入れた数字とメモを全部消します。問題の数字とヒントで入れた数字は残ります。タイマー・答え合わせ・ヒントの回数は戻りません。"
          : "入れた数字とメモを全部消します。紙から入れた問題の数字は残ります。",
      ok: "消す",
    });
    if (!ok) return;
    const s = this.s;
    const changes: Change[] = [];
    for (let i = 0; i < CELLS; i++) {
      if (this.locked(i)) continue;
      if (s.cells[i]) changes.push({ i, field: "cells", before: s.cells[i]!, after: 0 });
      if (s.notes[i]) changes.push({ i, field: "notes", before: s.notes[i]!, after: 0 });
    }
    this.commit(changes);
    if (finePointer()) this.focusCursor();
  }

  // ---- 永続化・タイマー ----

  private save(): void {
    const s = this.s;
    if (s.mode === "paper") {
      writePaper(this.deps.storage, {
        phase: s.solved ? "done" : s.inputPhase ? "input" : "solve",
        givens: boardString(s.givens),
        cells: boardString(s.cells),
        notes: s.notes,
        elapsedSec: s.elapsedSec,
      });
      return;
    }
    if (s.solved) return;
    const p: NanpureProgress = {
      cells: boardString(s.cells),
      notes: s.notes,
      elapsedSec: s.elapsedSec,
      checks: s.checks,
      reveals: s.reveals,
      revealed: [...s.revealed],
    };
    writeNanpureProgress(this.deps.storage, s.date, p);
  }

  private startTimer(): void {
    this.stopTimer();
    this.timer = setInterval(() => {
      if (document.visibilityState !== "visible" || this.s.solved || this.paused) return;
      this.s.elapsedSec++;
      const el = this.root.querySelector('[data-role="timer"]');
      if (el) el.textContent = fmtDuration(this.s.elapsedSec);
      if (this.s.elapsedSec % 10 === 0) this.save();
    }, 1000);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ---- 毎日の問題: サーバー ----

  /** 今日の問題を開いたことをサーバーに知らせる（ランキングの時計の始まり）。応答は待たない */
  openForRanking(): void {
    const code = this.s.link?.code;
    if (!code || this.s.mode !== "daily") return;
    this.deps.api.nanpure
      .open(this.s.date, code)
      .then((r) => {
        if (r.opened && r.named && !this.s.solved) this.setRankClockNote(true);
      })
      .catch((e) => dropLinkIfBad(this.deps, this.s, code, e));
  }

  private setRankClockNote(shown: boolean): void {
    for (const role of ["rank-clock-note", "rank-clock-pause"]) {
      const el = this.root.querySelector<HTMLElement>(`[data-role="${role}"]`);
      if (el) el.hidden = !shown;
    }
    const btn = this.root.querySelector<HTMLElement>(".timer-btn");
    if (shown) btn?.setAttribute("aria-describedby", "xw-rank-clock");
    else btn?.removeAttribute("aria-describedby");
  }

  private call<T>(fn: (code: string | null) => Promise<T>): Promise<T> {
    return withLink(this.deps, this.s, fn);
  }

  private async check(): Promise<void> {
    const s = this.s;
    if (s.solved || this.busy || this.paused || s.inputPhase) return;
    if (s.mode === "paper") return this.checkPaper();
    if (!s.cells.some((d, i) => d > 0 && s.givens[i] === 0)) {
      this.setStatus("まだ何も入力されていません");
      return;
    }
    this.busy = true;
    try {
      const r = await this.call((code) => this.deps.api.nanpure.check(s.date, boardString(s.cells), s.elapsedSec, code));
      s.mask = Array.from(r.mask);
      s.checks = r.checks ?? s.checks + 1;
      if (r.solved) {
        s.solved = true;
        s.solvedAt = new Date(this.deps.now()).toISOString();
        this.hint = null;
        clearNanpureProgress(this.deps.storage, s.date);
      } else this.save();
      this.recordResult(r.correct, r.total, r.solved);
      if (!r.solved) {
        const empty = s.cells.filter((d) => d === 0).length;
        this.setStatus(`正解 ${r.correct} / ${r.total} マス${empty ? `（空欄 ${empty}）` : ""}`);
      }
      this.refresh();
      if (r.solved) this.renderSolved(true);
      else if (finePointer()) this.focusCursor();
    } catch (e) {
      notify(errorKey(e) === "CHECK_LIMIT" ? "答え合わせの回数が上限に達しました" : errorMessage(e), { error: true });
    } finally {
      this.busy = false;
    }
  }

  /**
   * ヒント（押すたびに 1 回）。まずサーバーで盤面を確かめ、間違いがあれば印を付けて知らせる。
   * 間違いが無ければ、1 段目（技法と場所）→ 2 段目（関係するマス）→ 3 段目（決まるマスに数字を入れる）と進む
   */
  private async requestHint(): Promise<void> {
    const s = this.s;
    if (s.solved || this.busy || this.paused || s.mode !== "daily") return;
    if (s.cells.every((d) => d > 0)) {
      this.setStatus("空いているマスがありません。答え合わせをしてください");
      return;
    }
    this.busy = true;
    try {
      const r = await this.call((code) => this.deps.api.nanpure.hint(s.date, boardString(s.cells), code));
      s.reveals = r.hints ?? s.reveals + 1;
      if (r.wrong > 0) {
        s.mask = Array.from(r.mask);
        this.hint = null;
        this.save();
        this.refresh();
        this.setStatus(`間違っている数字が ${r.wrong} 個あります（印のマス）。直してから、もう一度ヒントを押してください`);
        return;
      }
      if (!this.hint) {
        const plan = planHint(s.cells);
        if (!plan) {
          this.save();
          this.setStatus("この盤面からは、次に決まるマスを見つけられませんでした");
          return;
        }
        this.hint = { plan, stage: 1 };
        this.statusMsg = null;
        announce(`ヒント 1/3。${hintStage1(plan)}`);
      } else if (this.hint.stage === 1) {
        this.hint = { plan: this.hint.plan, stage: 2 };
        this.statusMsg = null;
        announce(`ヒント 2/3。${hintStage2(this.hint.plan).text}`);
      } else {
        // 3 段目: 決まるマスに数字を入れる（ヒントで入れたマスとして、書き換えられないようにする）
        const { target } = this.hint.plan;
        const text = hintStage3(this.hint.plan);
        s.cells[target.cell] = target.digit;
        s.notes[target.cell] = 0;
        for (const j of PEERS[target.cell]!) s.notes[j]! &= ~bit(target.digit);
        s.revealed.add(target.cell);
        if (s.mask) s.mask[target.cell] = "1";
        s.cursor = target.cell;
        this.hint = null;
        this.save();
        this.refresh();
        this.setStatus(`${text}（ヒント 3/3。数字を入れました）`);
        return;
      }
      this.save();
      this.refresh();
    } catch (e) {
      notify(errorMessage(e), { error: true });
    } finally {
      this.busy = false;
    }
  }

  /** 端末の結果を更新（より良い記録のときだけ置換。連携中はサーバーも同時に記録済み） */
  private recordResult(correct: number, total: number, solved: boolean): void {
    const s = this.s;
    const candidate: LocalResult = {
      cells: boardString(s.cells),
      correctCells: correct,
      totalCells: total,
      solved,
      checks: s.checks,
      reveals: s.reveals,
      durationSec: s.elapsedSec,
      solvedAt: solved ? s.solvedAt : null,
      syncedTo: s.link ? [s.link.bookId] : [],
    };
    const existing = readResults(this.deps.storage, NANPURE_RESULTS_KEY)[s.date];
    if (!existing || betterSolve(candidate, existing) || candidate.cells !== existing.cells) {
      if (existing && !betterSolve(candidate, existing)) {
        candidate.solved = existing.solved || candidate.solved;
        candidate.syncedTo = existing.syncedTo.length ? existing.syncedTo : candidate.syncedTo;
      }
      writeResult(this.deps.storage, s.date, candidate, NANPURE_RESULTS_KEY);
    }
  }

  // ---- 紙の問題 ----

  /** 手がかりを固定して解き始める（ルール違反があれば止める） */
  private startSolving(): void {
    const s = this.s;
    if (!s.inputPhase) return;
    const given = s.cells.filter((d) => d > 0).length;
    if (given === 0) {
      this.setStatus("まず紙の問題の数字を入れてください");
      return;
    }
    if (conflicts(s.cells).size > 0) {
      this.setStatus("同じ行・列・ブロックに同じ数字があります（赤い数字）。入れ間違いを直してください");
      return;
    }
    s.givens = [...s.cells];
    s.inputPhase = false;
    this.undoStack = [];
    this.redoStack = [];
    this.statusMsg = null;
    this.save();
    this.renderMenu();
    this.refresh();
    this.startTimer();
    announce(`手がかり ${given} 個で解き始めます`);
    if (finePointer()) this.focusCursor();
  }

  private checkPaper(): void {
    const s = this.s;
    const empty = s.cells.filter((d) => d === 0).length;
    if (empty > 0) {
      this.setStatus(`空いているマスが ${empty} 個あります`);
      return;
    }
    if (!isComplete(s.cells)) {
      this.setStatus("同じ行・列・ブロックに同じ数字があります（赤い数字）");
      return;
    }
    s.solved = true;
    s.solvedAt = new Date(this.deps.now()).toISOString();
    this.save();
    this.refresh();
    this.renderSolved(true);
  }

  private async confirmNewPaper(): Promise<void> {
    const ok = await confirmAction({
      title: "別の問題を入れますか？",
      body: "今の問題と、入れた数字・メモを消します。紙の問題は 1 問だけ保存されるので、元には戻せません。",
      ok: "消して入れ直す",
      danger: true,
    });
    if (!ok) return;
    clearPaper(this.deps.storage);
    this.stopTimer();
    this.s = blankPaperState();
    this.undoStack = [];
    this.redoStack = [];
    this.hint = null;
    this.statusMsg = null;
    this.render();
  }

  // ---- 完成 ----

  private renderSolved(justSolved: boolean): void {
    const s = this.s;
    this.stopTimer();
    const box = this.root.querySelector<HTMLElement>('[data-role="result"]')!;
    if (s.mode === "paper") {
      box.innerHTML = `<section class="card pad solved-panel" aria-labelledby="np-solved-title">
        <h2 id="np-solved-title" tabindex="-1">完成！</h2>
        <dl class="solved-stats"><div><dt>タイム</dt><dd class="tnum">${fmtDuration(s.elapsedSec)}</dd></div></dl>
        <p class="muted">答えは登録されていないので、ルールどおりに全部埋まったことを確かめました。</p>
        <div class="play-actions"><button type="button" class="btn btn-primary" data-action="new-paper">別の問題を入れる</button></div>
      </section>`;
    } else {
      const stats = computeStats(
        Object.entries(readResults(this.deps.storage, NANPURE_RESULTS_KEY)).map(([date, r]) => ({ date, solved: r.solved, reveals: r.reveals })),
        s.date,
      );
      const share = canNativeShare() ? "結果を共有" : "結果をコピー";
      box.innerHTML = `<section class="card pad solved-panel" aria-labelledby="np-solved-title">
        <h2 id="np-solved-title" tabindex="-1">完成！</h2>
        <dl class="solved-stats">
          <div><dt>タイム</dt><dd class="tnum">${fmtDuration(s.elapsedSec)}</dd></div>
          <div><dt>答え合わせ</dt><dd class="tnum">${s.checks} 回</dd></div>
          <div><dt>ヒント</dt><dd class="tnum">${s.reveals} 回</dd></div>
          <div><dt>連続</dt><dd class="tnum">${stats.currentStreak} 日</dd></div>
        </dl>
        ${s.isToday ? `<p class="next-puzzle" data-role="next"></p>` : ""}
        <div class="play-actions">
          <button type="button" class="btn btn-primary" data-action="share">${share}</button>
          <a class="btn" href="${archiveHref("nanpure")}">過去の問題へ</a>
        </div>
        <div data-role="share-fallback"></div>
        <div class="solved-rank" data-role="rank"></div>
      </section>`;
      this.setRankClockNote(false);
      const rankBox = this.root.querySelector<HTMLElement>('[data-role="rank"]')!;
      void renderRankPanel(rankBox, {
        game: "nanpure",
        date: s.date,
        linked: () => s.link !== null,
        fetch: (): Promise<Ranking> => this.call((code) => this.deps.api.nanpure.ranking(s.date, code)),
        justSolved,
      });
      if (s.isToday) this.startCountdown();
    }
    this.root.querySelector<HTMLElement>('[data-role="pad"]')!.hidden = true;
    this.root.querySelector<HTMLElement>('[data-role="tools"]')!.hidden = true;
    this.root.querySelector<HTMLElement>('[data-role="hint"]')!.hidden = true;
    this.root.querySelector<HTMLElement>(".timer-btn")?.setAttribute("disabled", "");
    this.renderMenu();
    this.fitBoard();
    stampHanamaru(this.gridEl, justSolved);
    if (justSolved) {
      this.gridEl.classList.add("is-celebrate");
      this.root.querySelector<HTMLElement>("#np-solved-title")?.focus();
    }
  }

  private startCountdown(): void {
    const el = this.root.querySelector<HTMLElement>('[data-role="next"]');
    if (!el) return;
    const tick = () => {
      const ms = msUntilNextJstMidnight(this.deps.now());
      if (ms <= 0 || ms > 86_400_000) {
        el.innerHTML = `<a href="${puzzleHref("nanpure")}">新しい問題が出ています →</a>`;
        if (this.countdown) clearInterval(this.countdown);
        return;
      }
      el.textContent = `次の問題まで あと ${fmtRemaining(ms)}`;
    };
    tick();
    if (this.countdown) clearInterval(this.countdown);
    this.countdown = setInterval(tick, 30_000);
  }

  private async share(): Promise<void> {
    const s = this.s;
    if (s.mode !== "daily") return;
    const stats = computeStats(
      Object.entries(readResults(this.deps.storage, NANPURE_RESULTS_KEY)).map(([date, r]) => ({ date, solved: r.solved, reveals: r.reveals })),
      s.date,
    );
    const text = shareText({
      title: "xword ナンプレ",
      date: s.date,
      tag: s.level ? LEVEL_NAME[s.level] : undefined,
      durationSec: s.elapsedSec,
      checks: s.checks,
      reveals: s.reveals,
      hintUnit: "回",
      streak: stats.currentStreak,
      url: shareUrl("nanpure"),
    });
    if (canNativeShare()) {
      try {
        await navigator.share({ text });
        return;
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      notify("結果をコピーしました");
    } catch {
      const box = this.root.querySelector<HTMLElement>('[data-role="share-fallback"]');
      if (!box) return;
      box.innerHTML = `<label class="muted" for="np-share-text">コピーできなかったので、ここから選んでコピーしてください</label>
        <textarea id="np-share-text" class="share-text" readonly rows="4">${esc(text)}</textarea>`;
      const ta = box.querySelector<HTMLTextAreaElement>("textarea")!;
      ta.focus();
      ta.select();
    }
  }
}

function canNativeShare(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.share === "function" && !finePointer();
}

/** 紙の問題の空の状態（手がかりを入れる段階から） */
export function blankPaperState(): NanpureState {
  return {
    mode: "paper",
    date: "",
    isToday: false,
    level: null,
    givens: new Array<number>(CELLS).fill(0),
    cells: new Array<number>(CELLS).fill(0),
    notes: new Array<number>(CELLS).fill(0),
    revealed: new Set(),
    mask: null,
    cursor: 0,
    elapsedSec: 0,
    checks: 0,
    reveals: 0,
    solved: false,
    solvedAt: null,
    link: null,
    inputPhase: true,
  };
}

/** 読み込み中: 盤面と同じ大きさの骨組みを先に出す */
export function skeletonHtml(): string {
  return `<div class="play np-play is-loading" aria-busy="true">
    <div class="play-bar"><p class="play-title muted">読み込み中…</p></div>
    <div class="play-main np-main"><div class="np-board"><div class="np-grid" aria-hidden="true">${('<div class="np-row">' + '<div class="np-cell"></div>'.repeat(9) + "</div>").repeat(9)}</div></div></div>
  </div>`;
}
