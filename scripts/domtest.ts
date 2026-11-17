// DOM レベルのテスト: フェイク Api / KV を注入して boot → 入力 → 答え合わせ → 同期を jsdom で検証。
// 実行: npx tsx scripts/domtest.ts（Supabase には一切接続しない）
// 不変条件: ①未連携で解いた結果が端末に残る ②引き継ぎコードで連携済みなら、起動時に未同期分だけが 1 回同期される
//           ③同期済みなら再送しない ④誤りマスは答え合わせで赤くなり、入力すると消える
//           ⑤IME で語をまとめて確定すると全文字が盤面に入り、変換中は何も書かれず、確定の Enter で答え合わせも縦横切替もされない。
//            「入力を消す」は確認で「消す」を押すまで盤面を変えない
//           ⑥矢印は黒マスを飛ばして盤面を動き、語の外では未選択。Enter 1 回目でそのマスの語を選び、2 回目以降で縦横を切り替える
//           ⑦引き継ぎコードが無効（BAD_CODE）になったら連携だけ外れ、端末の記録は消えず、答え合わせはコードなしで続く
//           ⑧マイページの発行で端末の記録が全部預けられ、削除は確認ダイアログで「削除する」を押したときだけ実行され、端末の記録は残る
//           ⑨連携中・今日・未完答のときだけ、開いたことを 1 回だけ知らせる（ランキングの時計）。参加中だけ「時計は止まりません」を出す
//           ⑩完成パネル: 載っていれば「今日 N 人中 M 位」、名前なし・未連携は参加の案内（未連携ならサーバーを呼ばない）
//           ⑪マイページの名前: 連携中だけ出す。入力をそのまま送り、サーバーが返した名前を出す。拒否されても入力は残る。消すのは確認の後だけ
//           ⑫ランキングページ: 名前はエスケープ、自分の行は 50 位より下でも出て「あなた」と書く、0 人の表示、BAD_CODE なら連携を外してコードなしで出す
import { JSDOM } from "jsdom";
import { loadBank, type WordEntry } from "../src/lib/bank";
import { cellIndex, deriveSlots, scoreCells } from "../src/lib/grid";
import { toHiragana } from "../src/lib/kana";
import { createRng } from "../src/lib/rng";
import { memoryKV, progressKey, readLink, readResults, writeLink, writeResult } from "../src/lib/storage";
import type { Api, AppDeps, KV, Ranking, SolveRow, SyncItem } from "../src/lib/types";
import { readTemplates } from "./gen/bankio";
import { generatePuzzle } from "./gen/generate";
import { emptyHistory } from "./gen/history";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`❌ FAILED: ${msg}`);
    process.exit(1);
  }
}
const tick = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setTimeout(r, 0));
};

// ---- 問題フィクスチャ（合成バンク）----
function syntheticBank() {
  const ALPHA = "アイウエオカキクケコサシスセソタチツテトナニヌネノ";
  const rng = createRng(42);
  const entries: WordEntry[] = [];
  const seen = new Set<string>();
  const want: Record<number, number> = { 2: 150, 3: 400, 4: 320, 5: 200 };
  for (const [lenS, n] of Object.entries(want)) {
    const len = Number(lenS);
    let count = 0;
    while (count < n) {
      let k = "";
      for (let i = 0; i < len; i++) k += ALPHA[rng.int(0, ALPHA.length - 1)];
      if (seen.has(k) || k[0] === "ン") continue;
      seen.add(k);
      count++;
      entries.push({ kana: k, surface: k, category: "fixture", difficulty: 1, clues: [`fixture ${entries.length}`] });
    }
  }
  return loadBank(entries).bank;
}
const bank = syntheticBank();
const DATE = "2027-05-01";
const gen = generatePuzzle(DATE, bank, readTemplates(), emptyHistory());
const NOW = Date.UTC(2027, 4, 1, 3, 0); // JST 2027-05-01 12:00
const slots = deriveSlots(gen.spec.grid);

// ---- フェイク ----
interface World {
  api: Api;
  calls: {
    check: number;
    reveal: number;
    sync: SyncItem[][];
    checkCodes: (string | null)[];
    open: { date: string; code: string }[];
    rankingCodes: (string | null)[];
    names: (string | null)[];
  };
  rows: SolveRow[];
}
const emptyRanking = (date: string | null, code: string | null): Ranking => ({
  date: date ?? DATE,
  today: DATE,
  total: 0,
  rows: [],
  me: code ? { name: null, entry: null } : null,
});
/**
 * badCode: コード付きの呼び出しを BAD_CODE で拒否する（別端末で作り直された状態）
 * named: open_puzzle が「名前あり（参加中）」と返す / ranking: get_ranking の返り値
 */
function makeWorld(opts: { badCode?: boolean; named?: boolean; ranking?: Ranking } = {}): World {
  const calls: World["calls"] = { check: 0, reveal: 0, sync: [], checkCodes: [], open: [], rankingCodes: [], names: [] };
  const bad = (code: string | null) => {
    if (code && opts.badCode) throw new Error("BAD_CODE");
  };
  const rows: SolveRow[] = [];
  const api: Api = {
    async getPuzzle(date) {
      return { date: date ?? DATE, puzzle: (date ?? DATE) === DATE ? gen.spec : null };
    },
    async listDates() {
      return { dates: [DATE], latest: DATE, today: DATE };
    },
    async checkGrid(date, cells, _dur, code) {
      calls.check++;
      calls.checkCodes.push(code);
      bad(code);
      assert(date === DATE, "checkGrid の日付");
      const sc = scoreCells(gen.solution, cells);
      return { ...sc, checks: null };
    },
    async revealCell(_date, cell) {
      calls.reveal++;
      return gen.solution[cell]!;
    },
    async syncResults(code, items) {
      bad(code);
      calls.sync.push(items);
      for (const it of items) {
        const sc = scoreCells(gen.solution, it.cells);
        rows.push({
          puzzleDate: it.date,
          cells: it.cells,
          correctCells: sc.correct,
          totalCells: sc.total,
          solved: sc.solved,
          checks: it.checks,
          reveals: it.reveals,
          durationSec: it.durationSec,
          solvedAt: it.solvedAt,
        });
      }
      return { bookId: "b1", code, solves: rows };
    },
    async createBook() {
      throw new Error("domtest では使わない");
    },
    async rotateCode() {
      throw new Error("domtest では使わない");
    },
    async deleteBook() {
      throw new Error("domtest では使わない");
    },
    async openPuzzle(date, code) {
      calls.open.push({ date, code });
      bad(code);
      return { opened: true, named: opts.named ?? false };
    },
    async getRanking(date, code) {
      calls.rankingCodes.push(code);
      bad(code);
      return opts.ranking ?? emptyRanking(date, code);
    },
    async setRankingName(code, name) {
      bad(code);
      calls.names.push(name);
      if (name?.includes("ダメ")) throw new Error("NG_NAME");
      return name === null ? null : name.normalize("NFKC").trim(); // サーバーの正規化の代わり（全角にそろえる）
    },
  };
  return { api, calls, rows };
}

// ---- jsdom ----
function setupDom(url = "http://localhost/xword/"): { root: HTMLElement; hidden: () => HTMLInputElement } {
  const dom = new JSDOM(`<!doctype html><html><body><main id="app"></main></body></html>`, {
    url,
    pretendToBeVisual: true,
  });
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = dom.window;
  g.document = dom.window.document;
  g.HTMLElement = dom.window.HTMLElement;
  g.HTMLInputElement = dom.window.HTMLInputElement;
  g.Event = dom.window.Event;
  g.CustomEvent = dom.window.CustomEvent;
  // Node 22 では navigator がゲッターなので defineProperty で差し替える
  Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
  g.history = dom.window.history;
  Object.defineProperty(globalThis, "location", { value: dom.window.location, configurable: true });
  const root = dom.window.document.getElementById("app")!;
  return { root, hidden: () => root.querySelector<HTMLInputElement>('[data-role="hidden"]')! };
}

async function bootPuzzle(deps: AppDeps, url?: string) {
  const { boot } = await import("../src/app/puzzle");
  const dom = setupDom(url);
  await boot(dom.root, deps);
  await tick();
  return dom;
}

function typeIntoSlot(dom: ReturnType<typeof setupDom>, slotId: string, text: string): void {
  // カギをクリック → 方向とスロットが選ばれる（カーソルは最初の空マス）。先頭マスから打ちたいので
  // 先頭がカーソルでなければ先頭マスをクリックして合わせる（同じマスの再クリックは方向切替なので避ける）
  dom.root.querySelector<HTMLElement>(`[data-slot="${slotId}"]`)!.click();
  const firstCell = slots.find((s) => s.id === slotId)!.cells[0]!;
  const el = dom.root.querySelector<HTMLElement>(`[data-cell="${firstCell}"]`)!;
  if (!el.classList.contains("is-cursor")) el.click();
  const input = dom.hidden();
  input.value = text;
  input.dispatchEvent(new (globalThis as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
}

// ---- ⓪ ヒントはカーソルのマス 1 文字だけ開く（語を丸ごと見せない）----
{
  const world = makeWorld();
  const deps: AppDeps = { api: world.api, storage: memoryKV(), now: () => NOW };
  const dom = await bootPuzzle(deps);
  const cursor = slots[0]!.cells[0]!; // 初期カーソル
  dom.root.querySelector<HTMLElement>('[data-action="reveal"]')!.click();
  await tick();
  const revealed = dom.root.querySelectorAll<HTMLElement>(".xw-cell.is-revealed");
  assert(world.calls.reveal === 1 && revealed.length === 1, `ヒント 1 回で開くマスは 1 つ（${revealed.length}）`);
  assert(revealed[0]!.dataset.cell === String(cursor) && revealed[0]!.textContent!.includes(gen.solution[cursor]!), "開いたのはカーソルのマスで、文字は正解");
  dom.root.querySelector<HTMLElement>('[data-action="reveal"]')!.click();
  await tick();
  assert(world.calls.reveal === 1, "同じマスを二度は開かない（サーバーを呼ばない）");
}

// ---- ① 未連携で解く → 端末に結果が残る ----
{
  const kv: KV = memoryKV();
  const world = makeWorld();
  const deps: AppDeps = { api: world.api, storage: kv, now: () => NOW };
  const dom = await bootPuzzle(deps);
  assert(dom.root.querySelectorAll("[data-cell]").length === 49 - gen.spec.grid.join("").split("#").length + 1, "白マスの数だけセルが描画される");
  assert(dom.root.querySelectorAll("[data-slot]").length === slots.length, "全スロットのカギが並ぶ");

  // ④ わざと 1 マス間違えて答え合わせ → 赤表示 → 入力し直すと消える
  const first = slots[0]!;
  const wrong = Array.from(gen.answers[first.id]!);
  wrong[0] = wrong[0] === "ア" ? "イ" : "ア";
  typeIntoSlot(dom, first.id, wrong.join(""));
  dom.root.querySelector<HTMLElement>('[data-action="check"]')!.click();
  await tick();
  assert(world.calls.check === 1, "答え合わせが 1 回呼ばれる");
  assert(dom.root.querySelectorAll(".xw-cell.is-wrong").length === 1, "誤りマスが 1 つ赤くなる");
  typeIntoSlot(dom, first.id, gen.answers[first.id]!);
  assert(dom.root.querySelectorAll(".xw-cell.is-wrong").length === 0, "入力し直すと赤表示が消える");

  for (const s of slots) typeIntoSlot(dom, s.id, gen.answers[s.id]!);
  dom.root.querySelector<HTMLElement>('[data-action="check"]')!.click();
  await tick();
  assert(world.calls.check === 2, "2 回目の答え合わせ");
  assert(dom.root.querySelector(".solved-panel") !== null, "完成パネルが出る");
  const results = readResults(kv);
  assert(results[DATE]?.solved === true && results[DATE].checks === 2, "端末の結果が solved / checks=2 で残る");
  assert(results[DATE]!.syncedTo.length === 0, "未連携なので未同期");
  assert(kv.get(`xword:progress:v1:${DATE}`) === null, "完答したら途中保存は消える");
  console.log("[play] OK");

  // ---- ② コードで連携して起動 → 未同期分だけ 1 回同期、サーバー行で置換 ----
  writeLink(kv, { bookId: "b1", code: "K7QD2MXP9F3HWR6T" });
  const deps2: AppDeps = { api: world.api, storage: kv, now: () => NOW };
  const dom2 = await bootPuzzle(deps2);
  assert(world.calls.sync.length === 1 && world.calls.sync[0]!.length === 1, "同期が 1 回・1 件");
  assert(world.calls.sync[0]![0]!.date === DATE && world.calls.sync[0]![0]!.cells === gen.solution, "同期内容は完成盤面");
  const after = readResults(kv);
  assert(after[DATE]!.syncedTo.includes("b1"), "同期済みマークが付く");
  assert(dom2.root.querySelector(".solved-panel") !== null, "連携後も完成状態で表示");

  // ---- ③ 再起動 → 再送しない ----
  await bootPuzzle(deps2);
  assert(world.calls.sync.length === 2 && world.calls.sync[1]!.length === 0, "同期済みは再送せず、記録の取得だけ行う");
  console.log("[sync] OK");

  // ---- ⑦ コードが無効になった（別端末で作り直し）→ 連携だけ外れ、端末の記録は残る ----
  const deps3: AppDeps = { api: makeWorld({ badCode: true }).api, storage: kv, now: () => NOW };
  const dom3 = await bootPuzzle(deps3);
  assert(readLink(kv) === null, "BAD_CODE で連携が外れる");
  assert(readResults(kv)[DATE]?.solved === true, "端末の記録は消えない");
  assert(dom3.root.querySelector(".solved-panel") !== null, "完成状態のまま表示される");
}

// ---- ⑦' 答え合わせ中にコードが無効になっても、コードなしでやり直して採点される ----
{
  const kv: KV = memoryKV();
  writeLink(kv, { bookId: "b1", code: "K7QD2MXP9F3HWR6T" });
  const world = makeWorld();
  const dom = await bootPuzzle({ api: world.api, storage: kv, now: () => NOW }); // 起動時の同期は通る
  const rejecting = makeWorld({ badCode: true });
  world.api.checkGrid = rejecting.api.checkGrid; // その後、別端末で作り直された
  for (const s of slots) typeIntoSlot(dom, s.id, gen.answers[s.id]!);
  dom.root.querySelector<HTMLElement>('[data-action="check"]')!.click();
  await tick();
  assert(rejecting.calls.checkCodes.join(",") === "K7QD2MXP9F3HWR6T,", `コード付きで拒否 → コードなしで再試行（${rejecting.calls.checkCodes.join(",")}）`);
  assert(dom.root.querySelector(".solved-panel") !== null && readLink(kv) === null, "採点されて完成し、連携は外れる");
  assert(readResults(kv)[DATE]?.solved === true && readResults(kv)[DATE]!.syncedTo.length === 0, "結果は未同期として端末に残る");
  console.log("[bad code] OK");
}

// ---- ⑤ IME: 変換中は何も書かれず、確定で全文字が入る。確定の Enter は答え合わせにならない ----
{
  const kv: KV = memoryKV();
  const world = makeWorld();
  const deps: AppDeps = { api: world.api, storage: kv, now: () => NOW };
  const dom = await bootPuzzle(deps);
  const win = dom.root.ownerDocument.defaultView!;
  const slot = slots[0]!;
  const answer = gen.answers[slot.id]!;
  const hira = toHiragana(answer); // IME はひらがなで確定しても normalizeKana でカタカナになる
  dom.root.querySelector<HTMLElement>(`[data-slot="${slot.id}"]`)!.click();
  const input = dom.hidden();
  assert(input.getAttribute("inputmode") === "text", "既定は端末のキーボード（inputmode=text）");

  // Chrome の順: compositionstart → input(isComposing) × N → compositionend
  input.dispatchEvent(new win.CompositionEvent("compositionstart", { data: "" }));
  for (let i = 1; i <= hira.length; i++) {
    const part = hira.slice(0, i);
    input.value = part;
    input.dispatchEvent(new win.CompositionEvent("compositionupdate", { data: part }));
    input.dispatchEvent(new win.InputEvent("input", { isComposing: true, inputType: "insertCompositionText", data: part }));
  }
  assert(input.value === hira, "変換中は隠し input の値を消さない");
  assert(kv.get(progressKey(DATE)) === null, "変換中は盤面に書かない（途中保存が無い）");
  assert(dom.root.querySelectorAll(".xw-cell.is-preview").length === answer.length, "変換中の文字がマスに仮表示される");
  input.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", isComposing: true }));
  await tick();
  assert(world.calls.check === 0, "確定の Enter（変換中）は答え合わせにならない");
  input.dispatchEvent(new win.CompositionEvent("compositionend", { data: hira }));
  input.dispatchEvent(new win.InputEvent("input", { isComposing: false, inputType: "insertText" })); // Firefox/Safari は後から input が来る
  input.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", isComposing: false })); // Safari は確定の Enter が後から来る
  await tick();
  assert(world.calls.check === 0, "確定後の Enter 単独でも答え合わせにならない");
  const wordNow = [...dom.root.querySelectorAll<HTMLElement>(".xw-cell.is-word")].map((e) => Number(e.dataset.cell));
  assert(wordNow.length === slot.cells.length && slot.cells.every((c) => wordNow.includes(c)), "IME 確定直後の Enter（Safari の順）では縦横が切り替わらない");
  const got = slot.cells.map((c) => dom.root.querySelector(`[data-cell="${c}"] .xw-ch`)!.textContent).join("");
  assert(got === answer, `確定した全文字が語に入る（${got} / ${answer}）`);
  assert(dom.root.querySelectorAll(".xw-cell.is-preview").length === 0, "確定後に仮表示は残らない");
  const filled = dom.root.querySelectorAll<HTMLElement>("[data-cell]");
  const outside = [...filled].filter((el) => !slot.cells.includes(Number(el.dataset.cell)) && el.querySelector(".xw-ch")!.textContent !== "");
  assert(outside.length === 0, "語の外のマスには何も入らない");
  assert(input.value === "", "確定後の隠し input は空");

  // 「入力を消す」は確認で「消す」を押すまで盤面を変えない（1 タップで全部消えない）
  dom.root.querySelector<HTMLElement>('[data-action="clear"]')!.click();
  assert(
    slot.cells.map((c) => dom.root.querySelector(`[data-cell="${c}"] .xw-ch`)!.textContent).join("") === answer,
    "「入力を消す」を押しただけでは盤面は変わらない（確認が出る）",
  );
  dom.root.querySelector<HTMLElement>('[data-action="clear-confirm"]')!.click();
  assert(slot.cells.every((c) => dom.root.querySelector(`[data-cell="${c}"] .xw-ch`)!.textContent === ""), "確認で「消す」を押すと消える");

  // IME オフのローマ字: 1 字ずつ input が来る。n は語末で確定
  dom.root.querySelector<HTMLElement>(`[data-slot="${slot.id}"]`)!.click();
  for (const ch of "pan") {
    input.value = ch;
    input.dispatchEvent(new win.InputEvent("input", { isComposing: false, inputType: "insertText", data: ch }));
  }
  const c0 = slot.cells[0]!;
  const c1 = slot.cells[1]!;
  assert(dom.root.querySelector(`[data-cell="${c0}"] .xw-ch`)!.textContent === "パ", "pa → パ");
  assert(dom.root.querySelector(`[data-cell="${c1}"]`)!.classList.contains("is-preview"), "未確定の n はカーソルのマスに仮表示");
  input.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight" }));
  assert(dom.root.querySelector(`[data-cell="${c1}"] .xw-ch`)!.textContent === "ン", "カーソル移動で n → ン が確定");

  // ゛は直前に打った文字に付く（カーソルは進んでいる）
  dom.root.querySelector<HTMLElement>('[data-action="clear"]')!.click();
  dom.root.querySelector<HTMLElement>('[data-action="clear-confirm"]')!.click();
  typeIntoSlot(dom, slot.id, "カ");
  dom.root.querySelector<HTMLElement>('[data-key="dakuten"]')!.click();
  assert(dom.root.querySelector(`[data-cell="${c0}"] .xw-ch`)!.textContent === "ガ", "カ → ゛ → ガ");

  // 切替: 50 音パネルにすると OS キーボードを出さない（inputmode=none）。端末ごとに保存
  dom.root.querySelector<HTMLElement>('[data-action="kb-mode"]')!.click();
  assert(dom.root.querySelector(".kb.kb-screen") !== null && input.getAttribute("inputmode") === "none", "50 音パネルに切り替わる");
  assert(kv.get("xword:kb") === "screen", "切替は端末に保存される");
  console.log("[ime] OK");
}

// ---- ⑥ 矢印で盤面を動く → 語の外では未選択 → Enter 1 回目で選ぶ → 2 回目以降で縦横切替。黒マスは飛ばす ----
{
  const world = makeWorld();
  const deps: AppDeps = { api: world.api, storage: memoryKV(), now: () => NOW };
  const dom = await bootPuzzle(deps);
  const win = dom.root.ownerDocument.defaultView!;
  const input = dom.hidden();
  const key = (k: string) => input.dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true }));
  const cursor = () => Number(dom.root.querySelector<HTMLElement>(".xw-cell.is-cursor")!.dataset.cell);
  const word = () => [...dom.root.querySelectorAll<HTMLElement>(".xw-cell.is-word")].map((e) => Number(e.dataset.cell));
  const isWord = (cells: number[]) => word().length === cells.length && cells.every((c) => word().includes(c));

  // ヨコの語の先頭で、タテの語も通るマス X
  const across = slots.find((a) => a.dir === "A" && slots.some((d) => d.dir === "D" && d.cells.includes(a.cells[0]!)))!;
  const X = across.cells[0]!;
  const down = slots.find((d) => d.dir === "D" && d.cells.includes(X))!;
  const away = down.cells.indexOf(X) < down.cells.length - 1 ? "ArrowDown" : "ArrowUp"; // タテの語の隣の白マスへ
  const back = away === "ArrowDown" ? "ArrowUp" : "ArrowDown";

  dom.root.querySelector<HTMLElement>(`[data-slot="${across.id}"]`)!.click();
  assert(cursor() === X && isWord(across.cells), "カギを選ぶとヨコの語が選ばれる");
  key("ArrowRight");
  assert(cursor() === across.cells[1] && isWord(across.cells), "語の中の移動は選択のまま");
  key("ArrowLeft");
  key(away);
  assert(cursor() !== X && word().length === 0 && dom.root.querySelector(".xw-cell.is-pointing") !== null, "語の外へ出ると未選択（語の色なし）");
  key(back);
  assert(cursor() === X && word().length === 0, "戻っても Enter までは未選択");
  key("Enter");
  assert(isWord(across.cells) && dom.root.querySelector(".xw-cell.is-pointing") === null, "Enter 1 回目でそのマスの語を選ぶ");
  key("Enter");
  assert(cursor() === X && isWord(down.cells), "Enter 2 回目で縦横を切り替える");
  key("Enter");
  assert(isWord(across.cells), "Enter 3 回目でまた切り替える");
  assert(world.calls.check === 0, "Enter 単独では答え合わせしない");

  // 黒マスを飛ばす: 白・黒・白 と縦に並ぶ列で、上の白から ↓ で下の白へ
  const g = gen.spec.grid;
  let from = -1;
  let to = -1;
  for (let r = 0; r + 2 < 7 && from < 0; r++)
    for (let c = 0; c < 7 && from < 0; c++)
      if (g[r]![c] !== "#" && g[r + 1]![c] === "#" && g[r + 2]![c] !== "#") {
        from = cellIndex(r, c);
        to = cellIndex(r + 2, c);
      }
  assert(from >= 0, "フィクスチャに 白・黒・白 の縦並びがある");
  dom.root.querySelector<HTMLElement>(`[data-cell="${from}"]`)!.click();
  key("ArrowDown");
  assert(cursor() === to, "矢印は黒マスを飛ばして次の白マスへ");
  console.log("[arrows] OK");
}

// ---- ⑧ マイページ: 発行で端末の記録を全部預けてコードを保存。削除は確認ダイアログで「削除する」を押したときだけ実行し、端末の記録は残す ----
{
  const kv: KV = memoryKV();
  writeResult(kv, DATE, {
    cells: gen.solution, correctCells: 1, totalCells: 1, solved: true, checks: 1, reveals: 0,
    durationSec: 60, solvedAt: null, syncedTo: [],
  });
  const world = makeWorld();
  const created: SyncItem[][] = [];
  let deleted = 0;
  world.api.createBook = async (items) => {
    created.push(items);
    return { bookId: "b9", code: "ABCDEFGHJKMNPQRS", solves: [] };
  };
  world.api.deleteBook = async () => {
    deleted++;
  };
  const { boot } = await import("../src/app/mypage");
  const dom = setupDom();
  await boot(dom.root, { api: world.api, storage: kv, now: () => NOW });
  const press = async (action: string) => {
    dom.root.querySelector<HTMLElement>(`[data-action="${action}"]`)!.click();
    await tick();
  };
  await press("issue");
  assert(created.length === 1 && created[0]!.length === 1 && created[0]![0]!.date === DATE, "発行で端末の記録が全部送られる");
  assert(readLink(kv)?.code === "ABCDEFGHJKMNPQRS", "コードが端末に保存される");
  assert(dom.root.querySelector('[data-role="code"]')!.textContent === "ABCD-EFGH-JKMN-PQRS", "発行直後はコードを区切って表示");
  const doc = dom.root.ownerDocument;
  await press("delete");
  assert(deleted === 0 && readLink(kv) !== null, "削除ボタンを押しただけでは実行しない（確認が出る）");
  doc.querySelector<HTMLElement>('#xw-confirm [data-confirm="no"]')!.click();
  await tick();
  assert(deleted === 0 && readLink(kv) !== null, "確認で「やめる」なら実行しない");
  await press("delete");
  doc.querySelector<HTMLElement>('#xw-confirm [data-confirm="yes"]')!.click();
  await tick();
  assert(deleted === 1 && readLink(kv) === null, "確認で「削除する」を押すと削除し、連携を外す");
  assert(readResults(kv)[DATE]?.solved === true, "サーバーを削除しても端末の記録は残る");
  console.log("[mypage] OK");
}

// ---- ⑨ 開いたことを知らせる（ランキングの時計）。参加中だけ注記を出す ----
const LINK = { bookId: "b1", code: "K7QD2MXP9F3HWR6T" };
const solveAll = async (dom: ReturnType<typeof setupDom>) => {
  for (const s of slots) typeIntoSlot(dom, s.id, gen.answers[s.id]!);
  dom.root.querySelector<HTMLElement>('[data-action="check"]')!.click();
  await tick();
};
{
  const kv = memoryKV();
  writeLink(kv, LINK);
  const world = makeWorld({ named: true });
  const dom = await bootPuzzle({ api: world.api, storage: kv, now: () => NOW });
  assert(world.calls.open.length === 1 && world.calls.open[0]!.date === DATE && world.calls.open[0]!.code === LINK.code, "連携中・今日・未完答なら、今日の日付とコードで 1 回知らせる");
  const note = dom.root.querySelector<HTMLElement>('[data-role="rank-clock-note"]')!;
  assert(!note.hidden && note.textContent!.includes("ランキングの時計は止まりません"), "参加中は「ランキングの時計は止まりません」が見える");
  assert(dom.root.querySelector(".timer-btn")!.getAttribute("aria-describedby") === "xw-rank-clock", "一時停止ボタンの説明として読み上げられる");

  const notNamed = makeWorld({ named: false });
  const dom2 = await bootPuzzle({ api: notNamed.api, storage: kv, now: () => NOW });
  assert(notNamed.calls.open.length === 1 && dom2.root.querySelector<HTMLElement>('[data-role="rank-clock-note"]')!.hidden, "名前が無ければ知らせるが、注記は出さない");

  const unlinked = makeWorld({ named: true });
  await bootPuzzle({ api: unlinked.api, storage: memoryKV(), now: () => NOW });
  assert(unlinked.calls.open.length === 0, "未連携なら知らせない");

  const past = makeWorld({ named: true });
  await bootPuzzle({ api: past.api, storage: kv, now: () => NOW + 86_400_000 }, `http://localhost/xword/?d=${DATE}`);
  assert(past.calls.open.length === 0, "過去の問題（?d=昨日）を開いても知らせない");

  const solvedKv = memoryKV();
  writeLink(solvedKv, LINK);
  writeResult(solvedKv, DATE, { cells: gen.solution, correctCells: 1, totalCells: 1, solved: true, checks: 1, reveals: 0, durationSec: 60, solvedAt: null, syncedTo: ["b1"] });
  const done = makeWorld({ named: true });
  await bootPuzzle({ api: done.api, storage: solvedKv, now: () => NOW });
  assert(done.calls.open.length === 0, "完答済みなら知らせない");
  console.log("[ranking: open] OK");
}

// ---- ⑩ 完成パネルのランキング欄 ----
{
  const entry = { rank: 2, name: "サトウ", sec: 248, reveals: 0, checks: 1, solvedAt: "2027-05-01T03:00:00Z" };
  const ranked: Ranking = { date: DATE, today: DATE, total: 3, rows: [entry], me: { name: "サトウ", entry } };
  const kv = memoryKV();
  writeLink(kv, LINK);
  const world = makeWorld({ named: true, ranking: ranked });
  const dom = await bootPuzzle({ api: world.api, storage: kv, now: () => NOW });
  await solveAll(dom);
  const box = dom.root.querySelector<HTMLElement>('[data-role="rank"]')!;
  assert(box.textContent!.includes("今日 3 人中 2 位") && box.textContent!.includes("4:08"), `載っていれば順位とランキングのタイム（${box.textContent}）`);
  assert(box.querySelector<HTMLAnchorElement>(`a[href$="ranking?d=${DATE}"]`) !== null, "その日のランキングへのリンク");
  assert(dom.root.querySelector<HTMLElement>('[data-role="rank-clock-note"]')!.hidden, "完成したら「時計は止まりません」は消す");

  const unnamedKv = memoryKV();
  writeLink(unnamedKv, LINK);
  const unnamed = makeWorld();
  const dom2 = await bootPuzzle({ api: unnamed.api, storage: unnamedKv, now: () => NOW });
  await solveAll(dom2);
  const box2 = dom2.root.querySelector<HTMLElement>('[data-role="rank"]')!;
  assert(box2.textContent!.includes("名前を付ける") && box2.querySelector('a[href$="mypage"]') !== null, "名前が無ければマイページで名前を付ける案内");

  const anon = makeWorld();
  const dom3 = await bootPuzzle({ api: anon.api, storage: memoryKV(), now: () => NOW });
  await solveAll(dom3);
  const box3 = dom3.root.querySelector<HTMLElement>('[data-role="rank"]')!;
  assert(box3.querySelector('a[href$="mypage"]') !== null && anon.calls.rankingCodes.length === 0, "未連携なら参加の案内だけで、ランキングは読まない");
  console.log("[ranking: solved panel] OK");
}

// ---- ⑪ マイページの名前 ----
{
  const { boot } = await import("../src/app/mypage");
  const unlinkedDom = setupDom();
  await boot(unlinkedDom.root, { api: makeWorld().api, storage: memoryKV(), now: () => NOW });
  assert(unlinkedDom.root.querySelector('[data-role="ranking-name"]') === null, "未連携なら名前の欄は出さない");

  const kv = memoryKV();
  writeLink(kv, LINK);
  const world = makeWorld();
  const dom = setupDom();
  await boot(dom.root, { api: world.api, storage: kv, now: () => NOW });
  await tick();
  assert(dom.root.querySelector('[data-role="rank-name-none"]') !== null, "連携中で名前が無ければ「まだ名前がありません」");
  const win = dom.root.ownerDocument.defaultView!;
  const submitName = async (value: string) => {
    dom.root.querySelector<HTMLInputElement>('[name="rankname"]')!.value = value;
    dom.root.querySelector<HTMLElement>('[data-role="name-form"]')!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
    await tick();
  };
  await submitName("ｻﾄｳ");
  assert(world.calls.names.join(",") === "ｻﾄｳ", "入力したそのままを送る（検査・正規化はサーバー）");
  assert(dom.root.querySelector('[data-role="rank-name"]')?.textContent === "サトウ", "サーバーが返した名前を出す");
  await submitName("ダメダメ");
  assert(dom.root.querySelector('[data-role="rank-name"]')?.textContent === "サトウ", "拒否されたら名前は変わらない");
  assert(dom.root.querySelector<HTMLInputElement>('[name="rankname"]')!.value === "ダメダメ", "拒否されても入力は残る");
  const doc = dom.root.ownerDocument;
  dom.root.querySelector<HTMLElement>('[data-action="name-remove"]')!.click();
  await tick();
  doc.querySelector<HTMLElement>('#xw-confirm [data-confirm="no"]')!.click();
  await tick();
  assert(world.calls.names.length === 2, "「名前を消す」は確認で「やめる」なら送らない");
  dom.root.querySelector<HTMLElement>('[data-action="name-remove"]')!.click();
  await tick();
  doc.querySelector<HTMLElement>('#xw-confirm [data-confirm="yes"]')!.click();
  await tick();
  assert(world.calls.names[2] === null && dom.root.querySelector('[data-role="rank-name-none"]') !== null, "確認で「消す」を押すと null を送り、未参加の表示に戻る");
  console.log("[ranking: mypage name] OK");
}

// ---- ⑫ ランキングページ ----
{
  const { boot } = await import("../src/app/ranking");
  const row = (rank: number, name: string) => ({ rank, name, sec: 100 + rank, reveals: 0, checks: 1, solvedAt: "2027-05-01T03:04:00Z" });
  const rows = Array.from({ length: 50 }, (_, i) => row(i + 1, i === 0 ? "<b>x</b>" : `モブ${i + 1}`));
  const mine = row(60, "ワタシ");
  const kv = memoryKV();
  writeLink(kv, LINK);
  const world = makeWorld({ ranking: { date: DATE, today: DATE, total: 60, rows, me: { name: "ワタシ", entry: mine } } });
  const dom = setupDom("http://localhost/xword/ranking");
  await boot(dom.root, { api: world.api, storage: kv, now: () => NOW });
  const trs = dom.root.querySelectorAll(".rank-table tbody tr:not(.rank-gap)");
  assert(trs.length === 51, `上位 50 行＋自分の行（${trs.length}）`);
  const first = dom.root.querySelector(".rank-table tbody tr td:nth-child(2)")!;
  assert(first.querySelector("b") === null && first.textContent === "<b>x</b>", "名前はエスケープして文字のまま出す");
  const me = dom.root.querySelector<HTMLElement>('[data-role="me-row"]')!;
  assert(me.textContent!.includes("ワタシ") && me.textContent!.includes("（あなた）") && me.textContent!.includes("60"), "50 位より下の自分の行に「あなた」と書く");
  assert(dom.root.textContent!.includes("12:04"), "完成時刻は JST の時:分");
  assert(world.calls.rankingCodes.join(",") === LINK.code, "連携中はコード付きで 1 回読む");

  const empty = makeWorld();
  const dom2 = setupDom("http://localhost/xword/ranking");
  await boot(dom2.root, { api: empty.api, storage: memoryKV(), now: () => NOW });
  assert(dom2.root.querySelector('[data-role="rank-empty"]')?.textContent?.includes("まだ誰も載っていません") === true, "0 人なら「まだ誰も載っていません」");
  assert(empty.calls.rankingCodes.join(",") === "", "未連携ならコードなしで読む");

  const badKv = memoryKV();
  writeLink(badKv, LINK);
  const bad = makeWorld({ badCode: true });
  const dom3 = setupDom("http://localhost/xword/ranking");
  await boot(dom3.root, { api: bad.api, storage: badKv, now: () => NOW });
  assert(readLink(badKv) === null && bad.calls.rankingCodes.length === 2 && bad.calls.rankingCodes[1] === null, "BAD_CODE なら連携を外し、コードなしで読み直す");
  assert(dom3.root.querySelector('[data-role="rank-empty"]') !== null, "読み直した表を出す");
  console.log("[ranking: page] OK");
}

console.log("✅ domtest passed");
process.exit(0);
