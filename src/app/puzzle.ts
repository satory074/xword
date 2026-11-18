// 盤面ページ（今日 / ?d=YYYY-MM-DD）。盤面・カギ・入力・答え合わせ・ヒント・完了表示。
// 解答はサーバーにしかない。答え合わせは api.checkGrid、ヒントは api.revealCell（カーソルのマス 1 文字だけ。語を丸ごと見せると想起が消える）。
import { fmtDateJa, fmtDuration, fmtRankTime, fmtRemaining, isDateKey, jstDateKey, msUntilNextJstMidnight } from "../lib/date";
import { errorKey } from "../lib/errors";
import { BLACK, CELLS, cellIndex, deriveSlots, EMPTY, SIZE, type Dir, type Slot } from "../lib/grid";
import { isGridKana } from "../lib/kana";
import { feedText, flushRomaji, romajiToKana } from "../lib/romaji";
import { shareText } from "../lib/share";
import { computeStats } from "../lib/stats";
import {
  betterSolve,
  clearLink,
  clearProgress,
  readProgress,
  readResults,
  writeProgress,
  writeResult,
  type Progress,
} from "../lib/storage";
import type { AppDeps, Link, LocalResult, PublicPuzzle, Ranking } from "../lib/types";
import {
  actionFromEvent,
  keyboardHtml,
  readKbMode,
  toggleDakuten,
  toggleHandakuten,
  writeKbMode,
  type KbMode,
  type KeyAction,
} from "./keyboard";
import { BAD_CODE_NOTICE, syncOnBoot } from "./sync";
import { archiveHref, puzzleHref, rankingHref, shareUrl } from "./routes";
import { announce, closeDialog, errorMessage, esc, finePointer, link, notify, openDialog, supportsPopover, togglePopover } from "./ui";

interface PlaySlot extends Slot {
  clue: string;
}

interface State {
  date: string;
  isToday: boolean;
  puzzle: PublicPuzzle;
  slots: PlaySlot[];
  cells: string[];
  /** 直近の答え合わせの正誤（'1' '0' '_' '#'）。入力で該当マスはクリアされる */
  mask: string[] | null;
  revealed: Set<number>;
  cursor: number;
  dir: Dir;
  elapsedSec: number;
  checks: number;
  reveals: number;
  solved: boolean;
  solvedAt: string | null;
  /** 引き継ぎコードの連携。あれば答え合わせ・ヒントをその記録帳に記録する */
  link: Link | null;
}

export async function boot(root: HTMLElement, deps: AppDeps): Promise<void> {
  const bookLink = await syncOnBoot(deps);

  const param = new URLSearchParams(window.location.search).get("d");
  const requested = param && isDateKey(param) ? param : null;
  root.innerHTML = skeletonHtml();
  const res = await deps.api.getPuzzle(requested);
  if (!res.puzzle) {
    root.innerHTML = `<div class="card pad"><p>${esc(fmtDateJa(res.date))}の問題は${requested ? "ありません" : "準備中です"}。</p>
      <p class="muted"><a href="${archiveHref("crossword")}">過去の問題</a>から選べます。</p></div>`;
    return;
  }
  const state = initState(res.date, requested === null, res.puzzle, bookLink, deps);
  const view = new PlayView(root, state, deps);
  view.render();
  // ランキングの時計は「今日の問題をコード付きで最初に開いた時刻」から。今日かどうかの最終判断はサーバー
  if (state.link && !state.solved && (state.isToday || state.date === jstDateKey(deps.now()))) view.openForRanking();
  if (state.isToday) watchForNewPuzzle(deps, state.date);
}

/** 読み込み中: 盤面と同じ大きさの骨組みを先に出す（読み込み後にレイアウトがずれない） */
function skeletonHtml(): string {
  return `<div class="play is-loading" aria-busy="true">
    <div class="play-bar"><p class="play-title muted">読み込み中…</p></div>
    <div class="play-main"><div class="board">
      <div class="clue-bar"></div>
      <div class="xw-grid-wrap"><div class="xw-grid" aria-hidden="true">${'<div class="xw-cell"></div>'.repeat(CELLS)}</div></div>
    </div></div>
  </div>`;
}

function initState(date: string, isToday: boolean, puzzle: PublicPuzzle, bookLink: Link | null, deps: AppDeps): State {
  const slots: PlaySlot[] = deriveSlots(puzzle.grid).map((s) => ({
    ...s,
    clue: puzzle.slots.find((p) => p.id === s.id)?.clue ?? "",
  }));
  const blank: string[] = [];
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) blank.push(puzzle.grid[r]![c] === BLACK ? BLACK : EMPTY);

  const state: State = {
    date,
    isToday,
    puzzle,
    slots,
    cells: blank,
    mask: null,
    revealed: new Set(),
    cursor: slots[0]!.cells[0]!,
    dir: "A",
    elapsedSec: 0,
    checks: 0,
    reveals: 0,
    solved: false,
    solvedAt: null,
    link: bookLink,
  };

  // 完答済み（ローカル or 同期済みサーバー記録）ならその状態を復元
  const result = readResults(deps.storage)[date];
  if (result?.solved && result.cells.length === CELLS) {
    state.cells = Array.from(result.cells);
    state.solved = true;
    state.solvedAt = result.solvedAt;
    state.checks = result.checks;
    state.reveals = result.reveals;
    state.elapsedSec = result.durationSec;
    state.mask = state.cells.map((ch) => (ch === BLACK ? BLACK : "1"));
    return state;
  }
  const progress = readProgress(deps.storage, date);
  if (progress && progress.cells.length === CELLS) {
    const saved = Array.from(progress.cells);
    if (saved.every((ch, i) => (ch === BLACK) === (blank[i] === BLACK))) {
      state.cells = saved;
      state.elapsedSec = progress.elapsedSec;
      state.checks = progress.checks;
      state.reveals = progress.reveals;
      state.revealed = new Set(progress.revealed);
    }
  } else if (result && result.cells.length === CELLS) {
    // 未完答の記録（別端末から同期）を途中状態として引き継ぐ
    state.cells = Array.from(result.cells);
    state.checks = result.checks;
    state.reveals = result.reveals;
    state.elapsedSec = result.durationSec;
  }
  return state;
}

/** 日付が変わっていたら知らせる（JST 0:00 の切り替わりをサーバーに聞く） */
function watchForNewPuzzle(deps: AppDeps, currentDate: string): void {
  let checking = false;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || checking) return;
    checking = true;
    deps.api
      .getPuzzle(null)
      .then((r) => {
        // 表示中の内容の上に差し込まない（読んでいる位置がずれる）。上部バーのリンクを出して知らせるだけ
        const a = document.querySelector<HTMLElement>('[data-role="new-puzzle"]');
        if (r.date !== currentDate && r.puzzle && a?.hidden) {
          a.hidden = false;
          notify(`新しい問題（${fmtDateJa(r.date)}）が出ました`);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        checking = false;
      });
  });
}

interface Placement {
  writes: { cell: number; ch: string }[];
  cursor: number;
}

/**
 * text をカーソルから語の末尾へ順に置く計画。IME の確定・画面キーボード・変換中プレビューで共通。
 * 開示済み（ヒント）のマスは 1 文字消費して通過し、書かない。語の末尾で打ち切り、余りは捨てる。
 * カーソルは最後に訪れたマスの次（無ければ語の最後のマス。折り返さない）。
 */
function planPlacement(slot: Slot | undefined, from: number, text: string[], revealed: Set<number>): Placement {
  if (text.length === 0) return { writes: [], cursor: from };
  const pos0 = slot ? slot.cells.indexOf(from) : -1;
  if (!slot || pos0 < 0) return { writes: revealed.has(from) ? [] : [{ cell: from, ch: text[0]! }], cursor: from };
  const writes: Placement["writes"] = [];
  let pos = pos0;
  for (let k = 0; k < text.length && pos < slot.cells.length; k++, pos++) {
    const cell = slot.cells[pos]!;
    if (!revealed.has(cell)) writes.push({ cell, ch: text[k]! });
  }
  return { writes, cursor: slot.cells[Math.min(pos, slot.cells.length - 1)]! };
}

class PlayView {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private hidden!: HTMLInputElement;
  // ---- 入力の一時状態（State には入れず、保存もしない）----
  /** IME 変換中（compositionstart〜compositionend） */
  private composing = false;
  /** 変換中の文字列（正規化済み）。マスに薄く描くだけで state には書かない */
  private preview = "";
  /** 未確定のローマ字（"k" "ky" "n"、"N" = nn の 2 つ目）。romaji.ts の約束どおり */
  private romaji = "";
  /** consumeHidden の再入ガード（Firefox は value 代入中に同期で compositionend を投げる） */
  private consuming = false;
  /** 直前に文字を書いたマス。゛゜はカーソルではなくここに掛ける（打った直後はカーソルが進んでいる） */
  private lastTyped: number | null = null;
  /**
   * カーソルのマスの語が「選ばれている」か。矢印キーで語の外へ出ると false（黄色い枠だけ・語の色なし）になり、
   * Enter（または文字入力・クリック）で true に戻る。true の間の Enter は縦横の切り替え
   */
  private selected = true;
  /** 直近の compositionend の時刻。Safari は IME 確定の Enter を compositionend の後に届けるので、直後の Enter は捨てる */
  private composedAt = Number.NEGATIVE_INFINITY;
  private kbMode: KbMode;
  // ---- 描画の一時状態 ----
  /** マスの要素（黒マスは null）。buildGrid で 1 回だけ作る */
  private cellEls: (HTMLElement | null)[] = [];
  private chEls: (HTMLElement | null)[] = [];
  /** 最後に読み上げた語（undefined = まだ描画していない。初回は読み上げない） */
  private announcedSlot: string | null | undefined = undefined;
  /** 状態行の文言（答え合わせの結果など）。null なら盤面の状態から決める。盤面へ書き込むと null に戻る */
  private statusMsg: string | null = null;
  /** 直前の visualViewport の高さ（OS キーボードが開いたことの検出用） */
  private lastViewportH = 0;
  /** 一時停止中（盤面とカギを隠し、入力も受け付けない） */
  private paused = false;
  private countdown: ReturnType<typeof setInterval> | null = null;

  constructor(
    private root: HTMLElement,
    private s: State,
    private deps: AppDeps,
  ) {
    // 既定は端末のキーボード（PC は物理キー、スマホは OS キーボード）。50 音パネルは切替で出す
    this.kbMode = readKbMode(deps.storage) ?? "device";
  }

  // ---- 描画 ----

  render(): void {
    const s = this.s;
    this.root.innerHTML = `
      <div class="play" data-role="play">
        <div class="play-bar">
          <h1 class="play-title">${esc(fmtDateJa(s.date))}の問題</h1>
          <div class="play-meta">
            <a class="new-puzzle-link" data-role="new-puzzle" href="${puzzleHref("crossword")}" hidden>新しい問題 →</a>
            <button type="button" class="timer-btn tnum" data-action="pause" aria-label="タイマーを一時停止">
              <span class="timer" data-role="timer">${fmtDuration(s.elapsedSec)}</span><span class="timer-icon" aria-hidden="true">⏸</span>
            </button>
            <button type="button" class="menu-btn" data-action="menu" aria-label="その他の操作" ${supportsPopover() ? `popovertarget="xw-menu"` : `aria-expanded="false" aria-controls="xw-menu"`}>⋯</button>
            <div class="menu" id="xw-menu" data-role="menu" ${supportsPopover() ? "popover" : "hidden"}></div>
          </div>
        </div>
        <p class="rank-clock-note" id="xw-rank-clock" data-role="rank-clock-note" hidden>ランキング参加中：一時停止しても、ランキングの時計は止まりません</p>
        ${this.introHtml()}
        <div class="play-main" data-role="play-main">
          <div class="board" data-role="board">
            <div class="clue-bar" data-role="clue-bar">
              <button type="button" class="clue-nav" data-action="prev-clue" aria-label="前のカギ">‹</button>
              <button type="button" class="clue-body" data-action="toggle-dir" data-role="current-clue"></button>
              <button type="button" class="clue-nav" data-action="next-clue" aria-label="次のカギ">›</button>
            </div>
            <div class="xw-grid-wrap">
              <div class="xw-grid" data-role="grid" aria-hidden="true"></div>
              <input class="hidden-input" data-role="hidden" type="text" tabindex="-1" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="解答の入力" aria-describedby="xw-cell-desc" inputmode="${this.kbMode === "screen" ? "none" : "text"}" />
            </div>
            <p id="xw-cell-desc" class="visually-hidden" data-role="cell-desc"></p>
            <div class="kb-wrap" data-role="keyboard">${keyboardHtml(this.kbMode)}</div>
            <div class="board-tools" data-role="tools">
              <p class="board-status" data-role="status"></p>
              <div class="tool-buttons">
                <button type="button" class="btn" data-action="reveal" aria-describedby="xw-hint-note">ヒント（1文字）</button>
                <button type="button" class="btn btn-primary" data-action="check">答え合わせ</button>
              </div>
              <span id="xw-hint-note" class="visually-hidden">開いた文字数は記録と共有文に残ります</span>
            </div>
            <div data-role="result"></div>
          </div>
          <section class="clue-lists" data-role="clue-lists" aria-label="カギ一覧">
            <div class="clue-cols">
              <div class="clue-col">
                <h2>ヨコのカギ</h2>
                <ol>${this.cluesHtml("A")}</ol>
              </div>
              <div class="clue-col">
                <h2>タテのカギ</h2>
                <ol>${this.cluesHtml("D")}</ol>
              </div>
            </div>
          </section>
          <div class="pause-cover" data-role="pause-cover" hidden>
            <p>一時停止中</p>
            <p class="muted" data-role="rank-clock-pause" hidden>ランキングの時計は止まりません</p>
            <button type="button" class="btn btn-primary" data-action="pause">再開する</button>
          </div>
        </div>
      </div>
      ${dialogsHtml()}`;
    this.hidden = this.root.querySelector<HTMLInputElement>('[data-role="hidden"]')!;
    this.renderMenu();
    // popover が使える環境では開閉はブラウザ（popovertarget）に任せる（外側クリックで閉じる・⋯ の再クリックで閉じる）。こちらは位置だけ合わせる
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
      this.startTimer();
      // PC はすぐ打てるように。スマホは勝手に OS キーボードを出さない（マスのタップで出す）
      if (finePointer()) this.focusHidden();
    }
  }

  /**
   * 今日の問題を開いたことをサーバーに知らせる（ランキングの時計の始まり。記録帳×日付で最初の 1 回だけ有効）。
   * 応答は待たない。失敗しても遊べる。参加中（名前あり）なら「時計は止まりません」を出す
   */
  openForRanking(): void {
    const code = this.s.link?.code;
    if (!code) return;
    this.deps.api
      .openPuzzle(this.s.date, code)
      .then((r) => {
        if (r.opened && r.named && !this.s.solved) this.setRankClockNote(true);
      })
      .catch((e) => {
        if (errorKey(e) !== "BAD_CODE" || this.s.link?.code !== code) return;
        clearLink(this.deps.storage);
        this.s.link = null;
        notify(BAD_CODE_NOTICE, { error: true });
      });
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

  /** 初めて来たときだけ盤面の上に出す案内（開いた瞬間にモーダルは出さない）。閉じるか遊び方を開いたら二度と出さない */
  private introHtml(): string {
    if (this.s.solved || this.deps.storage.get(INTRO_KEY) === "done") return "";
    return `<aside class="intro card" data-role="intro" aria-label="はじめての方へ">
      <p><b>はじめての方へ</b>　カギの答えをカタカナで埋める 7×7 のクロスワードです。小さい「ッ・ャ・ュ・ョ」は大きく（チョコ → チヨコ）、「ー」も 1 マスに入れます。</p>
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

  /** ⋯ メニューの中身（入力方法・タイマー表示の文言が状態で変わる） */
  private renderMenu(): void {
    const menu = this.root.querySelector<HTMLElement>('[data-role="menu"]');
    if (!menu) return;
    const timerHidden = this.deps.storage.get(TIMER_KEY) === "hidden";
    menu.innerHTML = `
      <button type="button" class="menu-item" data-action="kb-mode" data-mode="${this.kbMode === "device" ? "screen" : "device"}">${this.kbMode === "device" ? "50 音パネルで入力する" : "端末のキーボードで入力する"}</button>
      <button type="button" class="menu-item" data-action="toggle-timer">${timerHidden ? "タイマーを表示する" : "タイマーを隠す"}</button>
      <button type="button" class="menu-item" data-action="help">遊び方</button>
      <button type="button" class="menu-item menu-danger" data-action="clear"${this.s.solved ? " disabled" : ""}>入力を消す…</button>`;
  }

  /** ⋯ ボタンの真下・右揃えに出す（popover は既定だと画面中央に出る） */
  private positionMenu(): void {
    const menu = this.root.querySelector<HTMLElement>('[data-role="menu"]');
    const btn = this.root.querySelector<HTMLElement>('[data-action="menu"]');
    if (!menu || !btn) return;
    const r = btn.getBoundingClientRect();
    menu.style.top = `${Math.round(r.bottom + 4)}px`;
    menu.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
  }

  /** メニューの開閉。popover が使える環境では開くのは popovertarget に任せ、ここでは閉じるだけ */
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
    // キーボードで開いたら最初の項目へ（タップで開いたときは OS キーボードを閉じないよう動かさない）
    if (open && fromKeyboard) menu.querySelector<HTMLElement>(".menu-item")?.focus();
  }

  private applyTimerVisibility(): void {
    const hide = this.deps.storage.get(TIMER_KEY) === "hidden";
    this.root.querySelector<HTMLElement>('[data-role="timer"]')?.toggleAttribute("hidden", hide);
  }

  private dialog(role: string): HTMLDialogElement | null {
    return this.root.querySelector<HTMLDialogElement>(`[data-role="${role}"]`);
  }

  private openHelp(): void {
    if (this.root.querySelector('[data-role="intro"]')) this.closeIntro();
    const d = this.dialog("help-dialog");
    if (d) openDialog(d);
  }

  /** ダイアログを閉じたあと、PC なら盤面に戻る */
  private closeDialogs(): void {
    for (const d of this.root.querySelectorAll<HTMLDialogElement>("dialog")) closeDialog(d);
    if (finePointer() && !this.s.solved && !this.paused) this.focusHidden();
  }

  // ---- 一時停止 ----

  private togglePause(): void {
    if (this.s.solved) return;
    if (this.paused) this.resume();
    else this.pause();
  }

  private pause(): void {
    this.commitComposition();
    this.flushPendingRomaji();
    this.paused = true;
    this.stopTimer();
    this.saveProgress();
    this.hidden.blur();
    this.setPausedUi(true);
    announce("一時停止しました");
  }

  private resume(): void {
    this.paused = false;
    this.setPausedUi(false);
    this.startTimer();
    this.refresh();
    if (finePointer()) this.focusHidden();
    else this.root.querySelector<HTMLElement>('[data-action="pause"].timer-btn')?.focus();
  }

  /** 盤面とカギを隠して触れなくする（inert）。覆いの「再開する」だけ押せる */
  private setPausedUi(paused: boolean): void {
    const main = this.root.querySelector<HTMLElement>('[data-role="play-main"]');
    main?.classList.toggle("is-paused", paused);
    for (const el of this.root.querySelectorAll<HTMLElement>('[data-role="board"],[data-role="clue-lists"]')) el.toggleAttribute("inert", paused);
    const cover = this.root.querySelector<HTMLElement>('[data-role="pause-cover"]');
    if (cover) cover.hidden = !paused;
    const btn = this.root.querySelector<HTMLElement>(".timer-btn");
    btn?.setAttribute("aria-label", paused ? "タイマーを再開" : "タイマーを一時停止");
    const icon = this.root.querySelector<HTMLElement>(".timer-icon");
    if (icon) icon.textContent = paused ? "▶" : "⏸";
    if (paused) cover?.querySelector<HTMLElement>("button")?.focus();
  }

  private cluesHtml(dir: Dir): string {
    // data-slot は button だけに付ける（li にも付けると件数が倍になる）
    return this.s.slots
      .filter((x) => x.dir === dir)
      .map(
        (x) =>
          `<li><button type="button" class="clue-item" data-slot="${x.id}"><span class="clue-num">${x.num}</span><span class="clue-text">${esc(x.clue)}</span><span class="clue-len">(${x.len})</span></button></li>`,
      )
      .join("");
  }

  /** 49 マスを 1 回だけ作る。以後は renderGrid がクラスと文字だけ差し替える（打鍵ごとに作り直さない） */
  private buildGrid(): void {
    const s = this.s;
    const numAt = new Map<number, number>();
    for (const sl of s.slots) numAt.set(cellIndex(sl.r, sl.c), sl.num);
    let html = "";
    for (let i = 0; i < CELLS; i++) {
      // 黒マスには data-cell を付けない（クリック対象外。domtest は data-cell の数で白マスを数える）
      if (s.cells[i] === BLACK) {
        html += `<div class="xw-cell is-black"></div>`;
        continue;
      }
      const num = numAt.get(i);
      // --d: 完成時にマスを左上から斜めに順に色づける遅延（行＋列）
      html += `<div class="xw-cell" data-cell="${i}" style="--d:${Math.floor(i / SIZE) + (i % SIZE)}">${num ? `<span class="xw-num">${num}</span>` : ""}<span class="xw-ch"></span></div>`;
    }
    const grid = this.root.querySelector<HTMLElement>('[data-role="grid"]')!;
    grid.innerHTML = html;
    this.cellEls = Array.from({ length: CELLS }, () => null);
    this.chEls = Array.from({ length: CELLS }, () => null);
    for (const el of grid.querySelectorAll<HTMLElement>("[data-cell]")) {
      const i = Number(el.dataset.cell);
      this.cellEls[i] = el;
      this.chEls[i] = el.querySelector<HTMLElement>(".xw-ch");
    }
  }

  private renderGrid(): void {
    const s = this.s;
    const word = new Set(this.selected ? (this.currentSlot()?.cells ?? []) : []);
    // 変換中の文字列・未確定ローマ字を薄く重ねる（state には書かない）
    const overlay = new Map<number, string>();
    if (this.preview) {
      for (const w of planPlacement(this.currentSlot(), s.cursor, Array.from(this.preview).filter(isGridKana), s.revealed).writes) overlay.set(w.cell, w.ch);
    } else if (this.romaji && this.romaji !== "N" && !s.revealed.has(s.cursor)) {
      overlay.set(s.cursor, this.romaji);
    }
    for (let i = 0; i < CELLS; i++) {
      const el = this.cellEls[i];
      if (!el) continue;
      const ch = s.cells[i]!;
      const cls = ["xw-cell"];
      if (i === s.cursor) cls.push(this.selected ? "is-cursor" : "is-cursor is-pointing");
      if (word.has(i)) cls.push("is-word");
      if (s.mask && s.mask[i] === "0") cls.push("is-wrong");
      if (s.solved) cls.push("is-solved");
      if (s.revealed.has(i)) cls.push("is-revealed");
      const ov = overlay.get(i);
      if (ov !== undefined) cls.push("is-preview");
      const className = cls.join(" ");
      if (el.className !== className) el.className = className;
      const shown = ov ?? (ch === EMPTY ? "" : ch);
      const chEl = this.chEls[i]!;
      if (chEl.textContent !== shown) chEl.textContent = shown;
    }
  }

  private renderClueState(): void {
    const s = this.s;
    const cur = this.selected ? this.currentSlot() : undefined;
    // 交差するカギ（カーソルのマスを通る反対向きの語）は一覧で淡く示す
    const cross = cur ? s.slots.find((x) => x.dir !== cur.dir && x.cells.includes(s.cursor)) : undefined;
    let active: HTMLElement | null = null;
    for (const btn of this.root.querySelectorAll<HTMLElement>("[data-slot]")) {
      const slot = s.slots.find((x) => x.id === btn.dataset.slot)!;
      const isActive = slot.id === cur?.id;
      btn.classList.toggle("is-active", isActive);
      btn.classList.toggle("is-cross", slot.id === cross?.id);
      btn.classList.toggle("is-filled", slot.cells.every((c) => s.cells[c] !== EMPTY));
      if (isActive) {
        btn.setAttribute("aria-current", "true");
        active = btn;
      } else btn.removeAttribute("aria-current");
    }
    const bar = this.root.querySelector<HTMLElement>('[data-role="current-clue"]')!;
    // 読み上げ名は見えている文言そのもの（＋視覚的に隠した補足）。aria-label で置き換えない（WCAG 2.5.3）
    const barHtml = cur
      ? `<span class="clue-dir">${cur.dir === "A" ? "ヨコ" : "タテ"} ${cur.num}</span> ${esc(cur.clue)} <span class="clue-len">(${cur.len})</span><span class="visually-hidden">。押すとヨコとタテを切り替え</span>`
      : `<span class="muted">Enter（または同じマスをもう一度）でこのマスの語を選ぶ</span>`;
    if (bar.innerHTML !== barHtml) bar.innerHTML = barHtml;
    this.scrollClueIntoList(active);

    // 隠し input の説明（今のカギと何文字目か）。語が変わったときだけ読み上げる
    const desc = this.root.querySelector<HTMLElement>('[data-role="cell-desc"]')!;
    const ch = s.cells[s.cursor]!;
    const chText = ch === EMPTY ? "空" : ch;
    desc.textContent = cur
      ? `${cur.dir === "A" ? "ヨコ" : "タテ"} ${cur.num}、${cur.clue}（${cur.len} 文字）、${cur.cells.indexOf(s.cursor) + 1} 文字目、${chText}`
      : `${Math.floor(s.cursor / SIZE) + 1} 行 ${(s.cursor % SIZE) + 1} 列、${chText}。Enter で語を選ぶ`;
    const key = cur?.id ?? null;
    if (key !== this.announcedSlot) {
      if (this.announcedSlot !== undefined && cur) announce(`${cur.dir === "A" ? "ヨコ" : "タテ"} ${cur.num}、${cur.clue}、${cur.len} 文字`);
      this.announcedSlot = key;
    }
  }

  /** カギ一覧が自分でスクロールする（PC の）ときだけ、選択中の行が見えるように一覧の中だけ動かす。ページはスクロールさせない */
  private scrollClueIntoList(btn: HTMLElement | null): void {
    const list = this.root.querySelector<HTMLElement>('[data-role="clue-lists"]');
    if (!btn || !list || list.scrollHeight <= list.clientHeight) return;
    const top = btn.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    const bottom = top + btn.offsetHeight;
    if (top < list.scrollTop || bottom > list.scrollTop + list.clientHeight) list.scrollTop = Math.max(0, top - list.clientHeight / 3);
  }

  /** 状態行（答え合わせの結果など）。トーストと違って次の入力まで残る */
  private renderStatus(): void {
    const s = this.s;
    const el = this.root.querySelector<HTMLElement>('[data-role="status"]');
    if (!el) return;
    const allFilled = s.cells.every((ch) => ch !== EMPTY);
    const msg = this.statusMsg ?? (allFilled && !s.solved ? "全部埋まりました。答え合わせできます" : "");
    if (el.textContent !== msg) el.textContent = msg;
    this.root.querySelector<HTMLElement>('[data-action="check"]')?.classList.toggle("is-ready", allFilled && !s.solved && this.statusMsg === null);
  }

  /** 状態行に出して読み上げる。次に盤面へ書き込むまで残る */
  private setStatus(msg: string): void {
    this.statusMsg = msg;
    this.renderStatus();
    announce(msg);
  }

  /**
   * マスの大きさを、見えている高さに収まるように決める（幅の上限は CSS の 100cqi）。
   * OS キーボードが開いている間（隠し input にフォーカス・ピンチズームしていない）は visualViewport の高さを使う。
   * 端末キーボードでは カギ欄＋盤面＋操作列、50 音モードでは さらにボタン列まで が入るようにする
   */
  private fitBoard(): void {
    const play = this.root.querySelector<HTMLElement>('[data-role="play"]');
    const bar = this.root.querySelector<HTMLElement>('[data-role="clue-bar"]');
    const kb = this.root.querySelector<HTMLElement>('[data-role="keyboard"]');
    const tools = this.root.querySelector<HTMLElement>('[data-role="tools"]');
    if (!play || !bar || !kb || !tools) return;
    const vv = window.visualViewport;
    const focused = document.activeElement === this.hidden;
    const vh = focused && vv && Math.abs(vv.scale - 1) < 0.01 ? vv.height : window.innerHeight;
    const chrome = bar.offsetHeight + kb.offsetHeight + (this.kbMode === "screen" ? tools.offsetHeight : 0) + 28;
    const v = `${Math.max(28, Math.floor((vh - chrome) / 7))}px`;
    if (play.style.getPropertyValue("--cell-h") !== v) play.style.setProperty("--cell-h", v);
  }

  /** 盤面（カギ欄から）を画面の上端に寄せる。OS キーボードが開いた直後と、50 音パネルが画面からはみ出すときに使う */
  private alignBoard(): void {
    const board = this.root.querySelector<HTMLElement>('[data-role="board"]');
    if (board && typeof board.scrollIntoView === "function") board.scrollIntoView({ block: "start" });
  }

  private onViewportResize(): void {
    const vv = window.visualViewport;
    const h = vv?.height ?? window.innerHeight;
    const opened = this.lastViewportH > 0 && h < this.lastViewportH - 120;
    this.lastViewportH = h;
    this.fitBoard();
    // OS キーボードが開いた。iOS はキーボードの動きが終わってから自分でもスクロールするので、その後に揃える
    if (opened && this.kbMode === "device" && !finePointer() && document.activeElement === this.hidden) {
      setTimeout(() => this.alignBoard(), 150);
    }
  }

  /**
   * 完成表示。操作（キー・ボタン）の場所を結果パネルに置き換える（スマホでも画面の外に出ない）。
   * justSolved: いま解けた（見出しへフォーカスを移し、マスを順に色づける）。読み込み時に完成済みなら false
   */
  private renderSolved(justSolved: boolean): void {
    const s = this.s;
    this.stopTimer();
    const stats = computeStats(
      Object.entries(readResults(this.deps.storage)).map(([date, r]) => ({ date, solved: r.solved, reveals: r.reveals })),
      s.date,
    );
    const share = canNativeShare() ? "結果を共有" : "結果をコピー";
    const box = this.root.querySelector<HTMLElement>('[data-role="result"]')!;
    box.innerHTML = `<section class="card pad solved-panel" aria-labelledby="xw-solved-title">
      <h2 id="xw-solved-title" tabindex="-1">完成！</h2>
      <dl class="solved-stats">
        <div><dt>タイム</dt><dd class="tnum">${fmtDuration(s.elapsedSec)}</dd></div>
        <div><dt>答え合わせ</dt><dd class="tnum">${s.checks} 回</dd></div>
        <div><dt>ヒント</dt><dd class="tnum">${s.reveals} 文字</dd></div>
        <div><dt>連続</dt><dd class="tnum">${stats.currentStreak} 日</dd></div>
      </dl>
      ${s.isToday ? `<p class="next-puzzle" data-role="next"></p>` : ""}
      <div class="play-actions">
        <button type="button" class="btn btn-primary" data-action="share">${share}</button>
        <a class="btn" href="${archiveHref("crossword")}">過去の問題へ</a>
      </div>
      <div data-role="share-fallback"></div>
      <div class="solved-rank" data-role="rank"></div>
    </section>`;
    this.setRankClockNote(false);
    void this.loadRank(justSolved);
    this.root.querySelector<HTMLElement>('[data-role="keyboard"]')!.hidden = true;
    this.root.querySelector<HTMLElement>('[data-role="tools"]')!.hidden = true;
    this.root.querySelector<HTMLElement>(".timer-btn")?.setAttribute("disabled", "");
    this.renderMenu();
    this.hidden.blur(); // 完成したら OS キーボードを閉じる
    this.fitBoard();
    if (s.isToday) this.startCountdown();
    if (justSolved) {
      this.root.querySelector<HTMLElement>('[data-role="grid"]')?.classList.add("is-celebrate");
      // 結果は見出しへのフォーカスで読み上げられる（同時にトーストは出さない）
      this.root.querySelector<HTMLElement>("#xw-solved-title")?.focus();
    }
  }

  /**
   * 完成パネルのランキング欄。未連携なら参加の案内だけ（サーバーを呼ばない）。
   * 連携中: 載っていれば「今日 N 人中 M 位」、名前があるのに載っていなければ理由、名前が無ければ名前の付け方
   */
  private async loadRank(justSolved: boolean): Promise<void> {
    const s = this.s;
    const box = this.root.querySelector<HTMLElement>('[data-role="rank"]');
    if (!box) return;
    const rankHref = rankingHref("crossword", s.date);
    const join = `<p class="muted">マイページで引き継ぎコードを発行して名前を付けると、ランキングに載ります。別の端末でも記録を続けられます（<a href="${link("mypage")}">マイページへ</a>）。</p>`;
    if (!s.link) {
      box.innerHTML = join;
      return;
    }
    box.innerHTML = `<p class="muted">ランキングを読み込み中…</p>`;
    let r: Ranking;
    try {
      r = await this.withLink((code) => this.deps.api.getRanking(s.date, code));
    } catch {
      box.innerHTML = `<p><a href="${rankHref}">ランキングを見る →</a></p>`;
      return;
    }
    const me = r.me;
    if (!s.link || !me) {
      box.innerHTML = join; // 途中でコードが無効になり、連携が外れた
    } else if (me.entry) {
      const day = r.date === r.today ? "今日" : fmtDateJa(r.date).replace(/^\d+年/, "");
      const msg = `${day} ${r.total} 人中 ${me.entry.rank} 位`;
      box.innerHTML = `<p class="solved-rank-line"><b class="tnum">${esc(msg)}</b>
          <span class="muted">（ランキングのタイム <span class="tnum">${fmtRankTime(me.entry.sec)}</span>）</span></p>
        <p><a href="${rankHref}">ランキングを見る →</a></p>`;
      if (justSolved) announce(msg);
    } else if (r.date !== r.today) {
      box.innerHTML = `<p><a href="${rankHref}">この日のランキングを見る →</a></p>`;
    } else if (me.name) {
      box.innerHTML = `<p class="muted">この記録はランキングの対象外です（その日のうちに、連携した端末で問題を開いてから解いた記録だけが載ります）。<a href="${rankHref}">ランキングを見る →</a></p>`;
    } else {
      box.innerHTML = `<p class="muted">マイページで名前を付けると、ランキングに載ります（<a href="${link("mypage")}">名前を付ける</a>・<a href="${rankHref}">ランキングを見る</a>）。</p>`;
    }
  }

  /** 次の問題（JST 0:00）までの残り時間。日付が変わったら新しい問題へのリンクにする */
  private startCountdown(): void {
    const el = this.root.querySelector<HTMLElement>('[data-role="next"]');
    if (!el) return;
    const tick = () => {
      const ms = msUntilNextJstMidnight(this.deps.now());
      if (ms <= 0 || ms > 86_400_000) {
        el.innerHTML = `<a href="${puzzleHref("crossword")}">新しい問題が出ています →</a>`;
        if (this.countdown) clearInterval(this.countdown);
        return;
      }
      el.textContent = `次の問題まで あと ${fmtRemaining(ms)}`;
    };
    tick();
    if (this.countdown) clearInterval(this.countdown);
    this.countdown = setInterval(tick, 30_000);
  }

  // ---- 入力 ----

  private bind(): void {
    const root = this.root;
    // 盤面・キー・カギ・ボタンのタップで隠し input からフォーカスを奪わない（click はこの後も発火する）。
    // これが無いとスマホはタップのたびに OS キーボードが閉じ、変換も途切れる
    root.addEventListener("pointerdown", (ev) => {
      if ((ev.target as HTMLElement).closest("[data-cell],[data-key],[data-slot],[data-action]")) ev.preventDefault();
    });
    root.addEventListener("click", (ev) => {
      const target = ev.target as HTMLElement;
      const cell = target.closest<HTMLElement>("[data-cell]");
      if (cell) {
        this.onCellTap(Number(cell.dataset.cell));
        return;
      }
      const li = target.closest<HTMLElement>("[data-slot]");
      if (li) {
        this.selectSlot(li.dataset.slot!);
        return;
      }
      const key = actionFromEvent(ev);
      if (key) {
        ev.preventDefault();
        this.commitComposition();
        this.flushPendingRomaji();
        this.onKey(key);
        this.focusHidden();
        return;
      }
      const btn = target.closest<HTMLElement>("[data-action]");
      const action = btn?.dataset.action;
      // カギ欄: ‹ › で前後のカギ、本文で縦横の切り替え（同じマスをもう一度タップ・Enter と同じ）
      if (action === "prev-clue" || action === "next-clue") this.nextSlot(action === "next-clue" ? 1 : -1);
      if (action === "toggle-dir") {
        this.commitComposition();
        this.flushPendingRomaji();
        this.onKey({ type: "toggleDir" });
        this.focusHidden();
      }
      // ⋯ メニューの項目を押したら閉じる
      if (btn?.closest('[data-role="menu"]')) this.toggleMenu(false);
      if (action === "menu" && !supportsPopover()) this.toggleMenu(undefined, (ev as MouseEvent).detail === 0);
      if (action === "pause") this.togglePause();
      if (action === "toggle-timer") {
        this.deps.storage.set(TIMER_KEY, this.deps.storage.get(TIMER_KEY) === "hidden" ? "shown" : "hidden");
        this.applyTimerVisibility();
        this.renderMenu();
      }
      if (action === "help") this.openHelp();
      if (action === "intro-close") this.closeIntro();
      if (action === "dialog-close") this.closeDialogs();
      if (action === "clear-confirm") {
        this.clearAll();
        this.closeDialogs();
      }
      if (action === "kb-mode") this.setKbMode(btn!.dataset.mode === "screen" ? "screen" : "device");
      if (action === "check") void this.check();
      if (action === "reveal") void this.reveal();
      // 入力を消す: 確認してから（1 タップで全部消えないように）
      if (action === "clear" && !this.s.solved) {
        const d = this.dialog("clear-dialog");
        if (d) openDialog(d);
      }
      if (action === "share") void this.share();
    });

    // 物理キーボード・OS キーボード（IME 含む）: 隠し input の value が唯一の真実。読んだら必ず空にするので、
    // input と compositionend の発火順がブラウザで違っても（Chrome: input→compositionend、Firefox/Safari: 逆）
    // 後から来た方は "" を読んで何もしない。変換中の input だけは無視する
    this.hidden.addEventListener("compositionstart", () => {
      this.composing = true;
      this.preview = "";
    });
    this.hidden.addEventListener("compositionupdate", (ev) => {
      this.preview = romajiToKana(ev.data ?? "");
      this.renderGrid();
    });
    this.hidden.addEventListener("input", (ev) => {
      if ((ev as InputEvent).isComposing || this.composing) return;
      this.consumeHidden(false);
    });
    this.hidden.addEventListener("compositionend", () => {
      this.composing = false;
      this.preview = "";
      this.composedAt = performance.now();
      this.consumeHidden(true);
    });
    this.hidden.addEventListener("blur", () => {
      // 末尾の n を確定し、compositionend を出さない Android IME の値も拾う
      this.composing = false;
      this.preview = "";
      this.consumeHidden(true);
      this.fitBoard();
    });
    this.hidden.addEventListener("focus", () => this.fitBoard());
    // OS キーボードの開閉・回転・ピンチズームでマスの大きさを合わせ直す
    this.lastViewportH = window.visualViewport?.height ?? window.innerHeight;
    window.visualViewport?.addEventListener("resize", () => this.onViewportResize());
    window.addEventListener("resize", () => this.fitBoard());
    this.hidden.addEventListener("keydown", (ev) => {
      // 229 = Chrome/Edge が IME 処理中に出す "Process"
      if (ev.isComposing || ev.keyCode === 229 || this.composing) return;
      // Esc: 盤面から出る（Tab は語の移動に使っているので、カギ一覧やボタンへはここから Tab で進む）。
      // 隠し input は tabindex=-1 で Tab 順に入れない（入ると Tab が語の移動に取られて出られない）。
      // 盤面へはカギ欄・カギ一覧のボタン（Enter）かマスのクリックで戻る
      if (ev.key === "Escape") {
        this.flushPendingRomaji();
        this.refresh();
        this.root.querySelector<HTMLElement>('[data-role="current-clue"]')?.focus();
        return;
      }
      if (ev.key === "Backspace") {
        ev.preventDefault();
        if (this.romaji && this.romaji !== "N") this.popRomaji();
        else {
          this.romaji = "";
          this.onKey({ type: "delete" });
        }
        return;
      }
      // 矢印は盤面を上下左右に自由に動く（黒マスは飛ばす）。語の外に出たら Enter で選ぶ
      const step: Record<string, [number, number]> = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
      const d = step[ev.key];
      if (d) {
        this.flushPendingRomaji();
        // 動けたときだけ既定動作を止める（端で行き先が無ければページのスクロールに任せる）
        if (this.moveFree(d[0], d[1])) ev.preventDefault();
        return;
      }
      const map: Record<string, KeyAction> = {
        Delete: { type: "delete" },
        " ": { type: "toggleDir" },
      };
      const a = map[ev.key];
      if (a) {
        ev.preventDefault();
        this.flushPendingRomaji();
        this.onKey(a);
      } else if (ev.key === "Tab") {
        ev.preventDefault();
        this.flushPendingRomaji();
        this.nextSlot(ev.shiftKey ? -1 : 1);
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        if (ev.ctrlKey || ev.metaKey) {
          this.flushPendingRomaji();
          this.refresh();
          void this.check();
          return;
        }
        // IME 確定の Enter は無視する。Chrome は isComposing / 229 で上で弾ける。Safari は確定の Enter を
        // compositionend の後に isComposing=false で届けることがあるので、直後 100ms の Enter も捨てる
        if (performance.now() - this.composedAt < 100) return;
        // 未確定のローマ字があれば、Enter はその確定だけ（pan + Enter → パン）
        if (this.romaji) {
          this.flushPendingRomaji();
          this.refresh();
          return;
        }
        // 1 回目: カーソルのマスの語を選ぶ。選ばれていれば縦横を切り替え（マスを 2 回クリックしたのと同じ）
        this.onKey({ type: "toggleDir" });
      }
      // それ以外（文字キー）は preventDefault しない → input イベントで受ける
    });
  }

  /** 隠し input の値を盤面へ。wordEnd なら未確定ローマ字も確定する */
  private consumeHidden(wordEnd: boolean): void {
    if (this.consuming) return;
    this.consuming = true;
    try {
      const raw = this.hidden.value;
      if (raw) this.hidden.value = "";
      const r = feedText(this.romaji, raw);
      this.romaji = wordEnd ? "" : r.buf;
      this.typeText(r.out + (wordEnd ? flushRomaji(r.buf) : ""));
      this.refresh();
    } finally {
      this.consuming = false;
    }
  }

  /** 文字列をカーソルから語に沿って書く（盤面に入れられる文字だけ）。IME 確定・画面キーボードの共通経路 */
  private typeText(text: string): void {
    const s = this.s;
    if (s.solved || this.paused) return;
    const chars = Array.from(text).filter(isGridKana);
    if (chars.length === 0) return;
    this.selected = true; // 未選択のマスに打ったら、そのマスの語を選んだことにする
    const p = planPlacement(this.currentSlot(), s.cursor, chars, s.revealed);
    for (const w of p.writes) {
      s.cells[w.cell] = w.ch;
      if (s.mask) s.mask[w.cell] = "_";
    }
    s.cursor = p.cursor;
    this.lastTyped = p.writes.length ? p.writes[p.writes.length - 1]!.cell : null;
    if (p.writes.length) {
      this.statusMsg = null;
      this.saveProgress();
    }
  }

  /** 未確定ローマ字を確定（n → ン、他は捨てる）。カーソル移動・タップ・Enter の前に呼ぶ */
  private flushPendingRomaji(): void {
    const out = flushRomaji(this.romaji);
    this.romaji = "";
    if (out) this.typeText(out);
  }

  private popRomaji(): void {
    this.romaji = this.romaji === "N" ? "" : this.romaji.slice(0, -1);
    this.refresh();
  }

  /** 変換中に別のマス等をタップしたとき: blur でブラウザ自身に確定させる（compositionend → consumeHidden）。呼び出し側が後で focus し直す */
  private commitComposition(): void {
    if (!this.composing) return;
    this.hidden.blur();
    this.composing = false;
    this.preview = "";
  }

  private focusHidden(): void {
    // 端末キーボードのスマホで、既にフォーカスがあるのにキーボードが閉じている（Android の戻るキー等）と
    // focus() だけでは再表示されないので、一度 blur してから focus する
    if (this.kbMode === "device" && !finePointer() && document.activeElement === this.hidden) this.hidden.blur();
    this.hidden.focus({ preventScroll: true });
    // 50 音パネル（スマホ）: パネルが画面からはみ出していたら盤面を上に寄せる（OS キーボードは出ないので iOS のスクロールと取り合わない）
    if (this.kbMode === "screen" && !finePointer()) {
      const kb = this.root.querySelector<HTMLElement>('[data-role="keyboard"]');
      if (kb && kb.getBoundingClientRect().bottom > window.innerHeight) this.alignBoard();
    }
  }

  /** 隠し input をカーソルのマスに重ねる（IME の候補窓がマスの横に出る）。位置は CSS が --r/--c と --cell から計算するので、マスの大きさが変わってもずれない */
  private placeHidden(): void {
    const st = this.hidden.style;
    st.setProperty("--r", String(Math.floor(this.s.cursor / SIZE)));
    st.setProperty("--c", String(this.s.cursor % SIZE));
  }

  private setKbMode(mode: KbMode): void {
    if (mode === this.kbMode) return;
    this.commitComposition();
    this.flushPendingRomaji();
    this.kbMode = mode;
    writeKbMode(this.deps.storage, mode);
    this.renderMenu();
    this.root.querySelector<HTMLElement>('[data-role="keyboard"]')!.innerHTML = keyboardHtml(mode);
    // inputmode の変更はクリックのジェスチャ内で blur → focus しないと iOS が反映しない
    this.hidden.setAttribute("inputmode", mode === "screen" ? "none" : "text");
    this.hidden.blur();
    this.refresh();
    this.fitBoard();
    this.focusHidden();
  }

  /**
   * 矢印キー: 盤面を (dr, dc) の向きに次の白マスまで動く（黒マスは飛ばす。端なら動かない）。
   * 選ばれている語の中にとどまる間は選択のまま。語の外に出たら未選択（Enter で選ぶ）
   */
  private moveFree(dr: number, dc: number): boolean {
    const s = this.s;
    const word = this.selected ? this.currentSlot() : undefined;
    let r = Math.floor(s.cursor / SIZE) + dr;
    let c = (s.cursor % SIZE) + dc;
    while (r >= 0 && r < SIZE && c >= 0 && c < SIZE) {
      const i = cellIndex(r, c);
      if (s.cells[i] !== BLACK) {
        s.cursor = i;
        this.lastTyped = null;
        this.selected = word !== undefined && word.cells.includes(i);
        // Enter で選ぶ語の向き: 今の向きの語が無いマスなら反対向き（クリックと同じ）
        if (!this.currentSlot()) s.dir = s.dir === "A" ? "D" : "A";
        this.refresh();
        return true;
      }
      r += dr;
      c += dc;
    }
    this.refresh();
    return false;
  }

  private onCellTap(i: number): void {
    if (this.s.cells[i] === BLACK) return;
    this.commitComposition();
    this.flushPendingRomaji();
    this.lastTyped = null;
    if (i === this.s.cursor && this.selected) {
      this.toggleDir();
    } else {
      this.s.cursor = i;
      if (!this.currentSlot()) this.s.dir = this.s.dir === "A" ? "D" : "A";
    }
    this.selected = true;
    this.refresh();
    this.focusHidden();
  }

  private selectSlot(id: string): void {
    const slot = this.s.slots.find((x) => x.id === id);
    if (!slot) return;
    this.commitComposition();
    this.flushPendingRomaji();
    this.lastTyped = null;
    this.s.dir = slot.dir;
    this.s.cursor = slot.cells.find((c) => this.s.cells[c] === EMPTY) ?? slot.cells[0]!;
    this.selected = true;
    this.refresh();
    this.focusHidden();
  }

  private currentSlot(): PlaySlot | undefined {
    return this.s.slots.find((x) => x.dir === this.s.dir && x.cells.includes(this.s.cursor));
  }

  private toggleDir(): void {
    const other: Dir = this.s.dir === "A" ? "D" : "A";
    if (this.s.slots.some((x) => x.dir === other && x.cells.includes(this.s.cursor))) this.s.dir = other;
  }

  private nextSlot(step: 1 | -1): void {
    const ordered = [...this.s.slots.filter((x) => x.dir === "A"), ...this.s.slots.filter((x) => x.dir === "D")];
    const cur = this.currentSlot();
    const idx = cur ? ordered.findIndex((x) => x.id === cur.id) : -1;
    const next = ordered[(idx + step + ordered.length) % ordered.length]!;
    this.selectSlot(next.id);
  }

  private onKey(a: KeyAction): void {
    const s = this.s;
    if (s.solved || this.paused) return;
    const slot = this.currentSlot();
    switch (a.type) {
      case "char": {
        this.typeText(a.ch);
        break;
      }
      case "dakuten":
      case "handakuten": {
        // 打った直後はカーソルが次のマスに進んでいるので、直前に書いたマスに掛ける（カ → ゛ → ガ）
        const target = this.lastTyped ?? s.cursor;
        const ch = s.cells[target]!;
        if (ch === EMPTY || ch === BLACK || s.revealed.has(target)) break;
        this.setCell(target, a.type === "dakuten" ? toggleDakuten(ch) : toggleHandakuten(ch));
        break;
      }
      case "delete": {
        this.lastTyped = null;
        this.selected = true;
        if (s.cells[s.cursor] !== EMPTY && !s.revealed.has(s.cursor)) {
          this.setCell(s.cursor, EMPTY);
        } else if (slot) {
          const pos = slot.cells.indexOf(s.cursor);
          if (pos > 0) {
            s.cursor = slot.cells[pos - 1]!;
            if (!s.revealed.has(s.cursor)) this.setCell(s.cursor, EMPTY);
          }
        }
        break;
      }
      case "prev":
        this.lastTyped = null;
        this.selected = true;
        this.move(-1);
        break;
      case "next":
        this.lastTyped = null;
        this.selected = true;
        this.move(1);
        break;
      case "toggleDir":
        // 未選択なら選ぶだけ、選ばれていれば縦横を切り替え（Enter・Space・画面の「ヨコ/タテ」で共通）
        this.lastTyped = null;
        if (this.selected) this.toggleDir();
        else this.selected = true;
        break;
    }
    this.refresh();
  }

  private setCell(i: number, ch: string): void {
    this.s.cells[i] = ch;
    if (this.s.mask) this.s.mask[i] = "_";
    this.statusMsg = null;
    this.saveProgress();
  }

  private move(step: 1 | -1): void {
    const slot = this.currentSlot();
    if (!slot) return;
    const pos = slot.cells.indexOf(this.s.cursor);
    const np = pos + step;
    if (np >= 0 && np < slot.cells.length) this.s.cursor = slot.cells[np]!;
  }

  private refresh(): void {
    this.renderGrid();
    this.renderClueState();
    this.renderStatus();
    this.placeHidden();
  }

  private clearAll(): void {
    const s = this.s;
    if (s.solved) return;
    for (let i = 0; i < CELLS; i++) if (s.cells[i] !== BLACK && !s.revealed.has(i)) s.cells[i] = EMPTY;
    s.mask = null;
    this.romaji = "";
    this.lastTyped = null;
    this.statusMsg = null;
    this.saveProgress();
    this.refresh();
    if (finePointer()) this.focusHidden();
  }

  // ---- 永続化・タイマー ----

  private progress(): Progress {
    const s = this.s;
    return { cells: s.cells.join(""), elapsedSec: s.elapsedSec, checks: s.checks, reveals: s.reveals, revealed: [...s.revealed] };
  }

  private saveProgress(): void {
    writeProgress(this.deps.storage, this.s.date, this.progress());
  }

  private startTimer(): void {
    this.stopTimer();
    this.timer = setInterval(() => {
      if (document.visibilityState !== "visible" || this.s.solved) return;
      this.s.elapsedSec++;
      const el = this.root.querySelector('[data-role="timer"]');
      if (el) el.textContent = fmtDuration(this.s.elapsedSec);
      if (this.s.elapsedSec % 10 === 0) this.saveProgress();
    }, 1000);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ---- サーバー呼び出し ----

  /**
   * 連携中ならコード付きで呼ぶ。コードが無効（BAD_CODE）なら連携を外し、コードなしで 1 回だけやり直す
   * （答え合わせ・ヒントは記録帳がなくても使えるべき。端末の記録は消さない）
   */
  private async withLink<T>(call: (code: string | null) => Promise<T>): Promise<T> {
    const code = this.s.link?.code ?? null;
    try {
      return await call(code);
    } catch (e) {
      if (!code || errorKey(e) !== "BAD_CODE") throw e;
      clearLink(this.deps.storage);
      this.s.link = null;
      notify(BAD_CODE_NOTICE, { error: true });
      return await call(null);
    }
  }

  private async check(): Promise<void> {
    const s = this.s;
    if (s.solved || this.busy || this.paused) return;
    if (!s.cells.some((ch) => ch !== BLACK && ch !== EMPTY)) {
      this.setStatus("まだ何も入力されていません");
      return;
    }
    this.busy = true;
    try {
      const r = await this.withLink((code) => this.deps.api.checkGrid(s.date, s.cells.join(""), s.elapsedSec, code));
      s.mask = Array.from(r.mask);
      s.checks = r.checks ?? s.checks + 1;
      if (r.solved) {
        s.solved = true;
        s.solvedAt = new Date(this.deps.now()).toISOString();
        clearProgress(this.deps.storage, s.date);
      } else {
        this.saveProgress();
      }
      this.recordResult(r.correct, r.total, r.solved);
      if (!r.solved) {
        // 結果はトーストではなく状態行に残す（次に書き込むまで消えない）。誤りマスは赤くなる
        const empty = s.cells.filter((ch) => ch === EMPTY).length;
        this.setStatus(`正解 ${r.correct} / ${r.total} マス${empty ? `（空欄 ${empty}）` : ""}`);
      }
      this.refresh();
      if (r.solved) this.renderSolved(true);
      else if (finePointer()) this.focusHidden();
    } catch (e) {
      const key = errorKey(e);
      notify(key === "CHECK_LIMIT" ? "答え合わせの回数が上限に達しました" : errorMessage(e), { error: true });
    } finally {
      this.busy = false;
    }
  }

  /** ヒント: カーソルのマス 1 文字だけ開ける（語を丸ごと見せない。残りは交差から推測してもらう） */
  private async reveal(): Promise<void> {
    const s = this.s;
    const slot = this.currentSlot();
    if (s.solved || this.busy || this.paused || !slot) return;
    const cell = s.cursor;
    if (s.revealed.has(cell)) {
      this.setStatus("このマスはすでに表示されています");
      return;
    }
    this.busy = true;
    try {
      const ch = Array.from(await this.withLink((code) => this.deps.api.revealCell(s.date, cell, code)))[0] ?? EMPTY;
      s.cells[cell] = ch;
      s.revealed.add(cell);
      if (s.mask) s.mask[cell] = "1";
      s.reveals++;
      this.saveProgress();
      this.setStatus(`${slot.dir === "A" ? "ヨコ" : "タテ"} ${slot.num} の 1 文字を表示しました（ヒント ${s.reveals} 文字目）`);
      this.refresh();
      if (finePointer()) this.focusHidden();
    } catch (e) {
      notify(errorMessage(e), { error: true });
    } finally {
      this.busy = false;
    }
  }

  /** ローカル結果を更新（より良い記録のときだけ置換。連携中はサーバーも同時に記録済み） */
  private recordResult(correct: number, total: number, solved: boolean): void {
    const s = this.s;
    const candidate: LocalResult = {
      cells: s.cells.join(""),
      correctCells: correct,
      totalCells: total,
      solved,
      checks: s.checks,
      reveals: s.reveals,
      durationSec: s.elapsedSec,
      solvedAt: solved ? s.solvedAt : null,
      syncedTo: s.link ? [s.link.bookId] : [],
    };
    const existing = readResults(this.deps.storage)[s.date];
    if (!existing || betterSolve(candidate, existing) || candidate.cells !== existing.cells) {
      if (existing && !betterSolve(candidate, existing)) {
        // 記録としては劣るが最新の盤面は保持したいので、記録値は既存を優先
        candidate.solved = existing.solved || candidate.solved;
        candidate.syncedTo = existing.syncedTo.length ? existing.syncedTo : candidate.syncedTo;
      }
      writeResult(this.deps.storage, s.date, candidate);
    }
  }

  /** 共有: スマホは OS の共有シート、PC はクリップボード。どちらも駄目なら選択できる欄に出す（トーストで流さない） */
  private async share(): Promise<void> {
    const s = this.s;
    const stats = computeStats(
      Object.entries(readResults(this.deps.storage)).map(([date, r]) => ({ date, solved: r.solved, reveals: r.reveals })),
      s.date,
    );
    const text = shareText({
      date: s.date,
      durationSec: s.elapsedSec,
      checks: s.checks,
      reveals: s.reveals,
      streak: stats.currentStreak,
      url: shareUrl("crossword"),
    });
    if (canNativeShare()) {
      try {
        await navigator.share({ text });
        return;
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") return; // 利用者が閉じた
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      notify("結果をコピーしました");
    } catch {
      const box = this.root.querySelector<HTMLElement>('[data-role="share-fallback"]');
      if (!box) return;
      box.innerHTML = `<label class="muted" for="xw-share-text">コピーできなかったので、ここから選んでコピーしてください</label>
        <textarea id="xw-share-text" class="share-text" readonly rows="4">${esc(text)}</textarea>`;
      const ta = box.querySelector<HTMLTextAreaElement>("textarea")!;
      ta.focus();
      ta.select();
    }
  }
}

/** OS の共有シートを使う（スマホ）。PC はクリップボードのほうが期待どおり */
function canNativeShare(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.share === "function" && !finePointer();
}

const INTRO_KEY = "xword:intro";
const TIMER_KEY = "xword:timer";

/** 遊び方・入力を消す の確認。root の中に置く（盤面ページは root を作り直さない） */
function dialogsHtml(): string {
  return `
  <dialog class="dialog" data-role="help-dialog" aria-labelledby="xw-help-title">
    <h2 id="xw-help-title">遊び方</h2>
    <ul class="help-list">
      <li>毎日 0 時（日本時間）に新しい 7×7 の問題が出ます。</li>
      <li>カギの答えをカタカナで入れます。小さい「ッ・ャ・ュ・ョ」は大きく（チョコ → チヨコ）、「ー」も 1 マスです。濁点・半濁点はそのまま（ガ・パ）。ひらがなで打っても大丈夫です。</li>
      <li>同じマスをもう一度押すか、上のカギ欄を押すと、ヨコとタテが切り替わります。‹ › で前後のカギへ。</li>
      <li>「答え合わせ」は何回でもでき、間違ったマスが赤くなります。回数は記録と共有文に残ります。</li>
      <li>「ヒント」はカーソルのマスの 1 文字だけを開けます。開けた文字数も記録と共有文に残ります。</li>
      <li>タイマーを押すと一時停止します（盤面は隠れます）。</li>
      <li>マイページで名前を付けるとランキングに載ります。ランキングのタイムは、今日の問題を最初に開いた時刻から完成までをサーバーが測ります。一時停止しても止まりません。</li>
    </ul>
    <h3>キー操作（PC）</h3>
    <dl class="help-keys">
      <div><dt>文字キー</dt><dd>入力（ローマ字・IME どちらでも）</dd></div>
      <div><dt>Backspace</dt><dd>消す</dd></div>
      <div><dt>矢印</dt><dd>マスを移動</dd></div>
      <div><dt>Enter・Space</dt><dd>マスの語を選ぶ／ヨコとタテを切り替え</dd></div>
      <div><dt>Tab・Shift+Tab</dt><dd>次・前のカギ</dd></div>
      <div><dt>Ctrl+Enter・⌘+Enter</dt><dd>答え合わせ</dd></div>
      <div><dt>Esc</dt><dd>盤面から出る（Tab でボタンやカギ一覧へ）</dd></div>
    </dl>
    <div class="dialog-actions">
      <button type="button" class="btn btn-primary" data-action="dialog-close">閉じる</button>
    </div>
  </dialog>
  <dialog class="dialog" data-role="clear-dialog" aria-labelledby="xw-clear-title">
    <h2 id="xw-clear-title">入力を消しますか？</h2>
    <p>入力した文字を全部消します。ヒントで開いた文字は残ります。タイマーと答え合わせの回数は戻りません。</p>
    <div class="dialog-actions">
      <button type="button" class="btn" data-action="dialog-close">やめる</button>
      <button type="button" class="btn btn-danger" data-action="clear-confirm">消す</button>
    </div>
  </dialog>`;
}

