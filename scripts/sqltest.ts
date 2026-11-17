// SQL のテスト: PGlite（プロセス内の Postgres）を Supabase に似せて、supabase/migrations/*.sql を本物のまま流す。
// 実行: npx tsx scripts/sqltest.ts（Supabase には一切接続しない）
// 不変条件（005 の「誰が何をできるか」）:
//   ①コード A では記録帳 B を読めず書けない。でたらめなコードは BAD_CODE
//   ②DB のどこにもコードの平文が残らない
//   ③anon は表を直接読み書きできず、内部関数も呼べない。問題の解答も直接は読めない
//   ④コードなしの答え合わせ・ヒントは何も記録しない（旧クライアントの呼び方も通る）
//   ⑤作り直した旧コード・削除した記録帳のコードは BAD_CODE になり、削除で記録も消える
//   ⑥記録帳の作成は 1 時間の上限を超えると BUSY
// ランキング（006。最新の「誰が何をできるか」は 006 の冒頭）:
//   ⑦anon は puzzle_opens / ranking_entries / ng_words・record_books の名前列に直接触れず、新しい内部関数も呼べない
//   ⑧open_puzzle は今日の分だけ・最初の 1 回だけ記録し、でたらめなコードは BAD_CODE
//   ⑨載るのは「名前あり・掲載停止でない・今日開いてからコード付きで初めて完答・30 秒以上」だけ。写した値は後から変わらない
//     （取り込み・開かずに完答・過去の問題は載らない。名前を消す・変える・記録帳の削除は全部の日に効く）
//   ⑩並びはヒント → 答え合わせ → タイム → 先に解いた ⑪rows は上位 50 件、自分の順位は 50 位より下でも返る
//   ⑫出力に記録帳 id・コード・ハッシュが無い ⑬名前の規則・NG 語（表記ゆれ込み）・判定はサーバーだけ
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const MIGRATIONS = path.resolve(import.meta.dirname, "../supabase/migrations");
const DENIED = "42501";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`❌ FAILED: ${msg}`);
    process.exit(1);
  }
}

// Supabase のうち、マイグレーションと権限の検査が依存する最小限。
// 既定権限（public の表・関数に anon / authenticated の全権限）も Supabase と同じにしておかないと、
// 「権限を剥がし忘れた」を見逃す。
const SUPABASE_STUB = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;

create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;

create schema extensions;
create extension pgcrypto schema extensions;
grant usage on schema extensions to anon, authenticated;
`;

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec(SUPABASE_STUB);
for (const f of fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort()) {
  await db.exec(fs.readFileSync(path.join(MIGRATIONS, f), "utf8"));
}

// 公開済みの問題を 1 つ（JST 昨日）。盤面は黒なしの 49 マス
const SOLUTION = "アイウエオカキ".repeat(7);
const DATE = (await db.query<{ d: string }>(
  "select to_char((now() at time zone 'Asia/Tokyo')::date - 1, 'YYYY-MM-DD') as d",
)).rows[0]!.d;
await db.query("insert into puzzles (puzzle_date, spec, solution, answers) values ($1, '{}', $2, '{}')", [DATE, SOLUTION]);
const PARTIAL = "ア" + "_".repeat(48);

/** PostgREST と同じく anon ロールで 1 文を実行し、結果の 1 列目を返す */
async function anon<T = unknown>(sql: string, params: unknown[] = []): Promise<T> {
  await db.exec("set role anon");
  try {
    const res = await db.query<{ r: T }>(sql, params);
    return res.rows[0]?.r as T;
  } finally {
    await db.exec("reset role");
  }
}

/** 失敗したら SQLSTATE とメッセージ、成功したら null */
async function failure(p: Promise<unknown>): Promise<{ code: string; message: string } | null> {
  try {
    await p;
    return null;
  } catch (e) {
    const err = e as { code?: string; message?: string };
    return { code: err.code ?? "unknown", message: err.message ?? "" };
  }
}

interface Book {
  book_id: string;
  code: string;
  solves: { puzzle_date: string; solved: boolean; checks: number }[];
}
const item = (cells: string, checks = 1) => JSON.stringify([{ date: DATE, cells, checks, reveals: 0, durationSec: 60, solvedAt: null }]);
const solvesCount = async () => Number((await db.query<{ n: number }>("select count(*)::int as n from solves")).rows[0]!.n);

// ---- ① 記録帳どうしは混ざらない ----
const A = await anon<Book>("select create_book($1::jsonb) as r", [item(SOLUTION)]);
const B = await anon<Book>("select create_book($1::jsonb) as r", [item(PARTIAL)]);
assert(/^[0-9A-HJKMNP-TV-Z]{16}$/.test(A.code), `コードは Crockford base32 の 16 文字（${A.code}）`);
assert(A.solves.length === 1 && A.solves[0]!.solved === true, "A は完答 1 件で作られる");
assert(B.solves.length === 1 && B.solves[0]!.solved === false, "B は途中 1 件で作られる");

const viaB = await anon<{ book_id: string; solves: Book["solves"] }>("select sync_results($1, '[]'::jsonb) as r", [B.code]);
assert(viaB.book_id === B.book_id && viaB.solves.length === 1 && viaB.solves[0]!.solved === false, "B のコードで見えるのは B の行だけ");
await anon("select check_grid($1::date, $2, 10, $3) as r", [DATE, SOLUTION, B.code]);
const aAfter = await anon<{ solves: Book["solves"] }>("select sync_results($1, '[]'::jsonb) as r", [A.code]);
assert(aAfter.solves.length === 1 && aAfter.solves[0]!.checks === 1, "B のコードで答え合わせしても A の行は変わらない");

const formatted = A.code.toLowerCase().replace(/(.{4})(?!$)/g, "$1-") + " ";
const viaFormatted = await anon<{ book_id: string; code: string }>("select sync_results($1, '[]'::jsonb) as r", [formatted]);
assert(viaFormatted.book_id === A.book_id && viaFormatted.code === A.code, `小文字・区切り・空白付きでも同じ記録帳で、正規形のコードが返る（${formatted}）`);
for (const bad of ["0000000000000000", "ABC", "", A.code.slice(0, 15) + "U"]) {
  const f = await failure(anon("select sync_results($1, '[]'::jsonb) as r", [bad]));
  assert(f?.message.includes("BAD_CODE") === true, `でたらめなコード「${bad}」は BAD_CODE（${f?.message}）`);
}
console.log("[sql] ① isolation OK");

// ---- ② コードの平文はどこにも残らない ----
for (const { table_name } of (await db.query<{ table_name: string }>(
  "select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
)).rows) {
  const dump = (await db.query<{ t: string | null }>(`select string_agg(x::text, E'\\n') as t from ${table_name} x`)).rows[0]!.t ?? "";
  for (const code of [A.code, B.code]) assert(!dump.includes(code), `${table_name} にコードの平文がない`);
}
const stored = await db.query("select 1 from record_books where id = $1 and code_hash = sha256(convert_to($2, 'UTF8'))", [A.book_id, A.code]);
assert(stored.rows.length === 1, "置いてあるのは sha256(コード) だけ");
console.log("[sql] ② no plaintext OK");

// ---- ③ anon は表にも内部関数にも直接触れない ----
for (const sql of [
  "select count(*) as r from record_books",
  "select count(*) as r from solves",
  `insert into solves (book_id, puzzle_date, puzzle_version, cells, total_cells) values ('${A.book_id}', '${DATE}', 1, '${SOLUTION}', 49)`,
  `delete from record_books where id = '${A.book_id}'`,
  `select book_for('${A.code}') as r`,
  `select book_rows('${A.book_id}') as r`,
  `select import_items('${A.book_id}', '[]'::jsonb) as r`,
  "select new_code() as r",
  `select hash_code('${A.code}') as r`,
  `select normalize_code('${A.code}') as r`,
]) {
  const f = await failure(anon(sql));
  assert(f?.code === DENIED, `anon で拒否: ${sql}（${f ? f.code : "通ってしまった"}）`);
}
assert((await anon<number>("select count(*)::int as r from puzzles")) === 0, "anon は puzzles を直接読めない（解答が出ない）");
console.log("[sql] ③ anon lockdown OK");

// ---- ④ コードなしは記録しない ----
const before = await solvesCount();
const legacy = await anon<{ solved: boolean; checks: number | null }>(
  "select check_grid(p_date => $1::date, p_cells => $2, p_duration_sec => 5) as r",
  [DATE, SOLUTION],
);
assert(legacy.solved === true && legacy.checks === null, "コードなし（旧クライアントの名前付き呼び出し）でも採点される");
await anon("select reveal_cell($1::date, 0) as r", [DATE]);
assert((await solvesCount()) === before, "コードなしの答え合わせ・ヒントでは solves が増えない");
console.log("[sql] ④ anonymous play records nothing OK");

// ---- ⑤ 作り直し・削除 ----
const newCode = await anon<string>("select rotate_code($1) as r", [A.code]);
assert(newCode !== A.code, "作り直すと別のコード");
assert((await failure(anon("select sync_results($1, '[]'::jsonb) as r", [A.code])))?.message.includes("BAD_CODE") === true, "旧コードは BAD_CODE");
assert((await anon<{ book_id: string }>("select sync_results($1, '[]'::jsonb) as r", [newCode])).book_id === A.book_id, "新コードで同じ記録帳");
await anon("select delete_book($1) as r", [newCode]);
assert((await failure(anon("select sync_results($1, '[]'::jsonb) as r", [newCode])))?.message.includes("BAD_CODE") === true, "削除した記録帳のコードは BAD_CODE");
const left = await db.query("select 1 from solves where book_id = $1", [A.book_id]);
assert(left.rows.length === 0, "削除で記録も消える");
console.log("[sql] ⑤ rotate / delete OK");

// ---- ⑥ 作成の上限 ----
const limit = Number((await db.query<{ n: number }>("select book_limit_per_hour() as n")).rows[0]!.n);
const made = Number((await db.query<{ n: number }>("select count(*)::int as n from record_books where created_at > now() - interval '1 hour'")).rows[0]!.n);
await db.query(
  "insert into record_books (code_hash) select extensions.gen_random_bytes(32) from generate_series(1, $1::int)",
  [limit - made],
);
const busy = await failure(anon("select create_book('[]'::jsonb) as r"));
assert(busy?.message.includes("BUSY") === true, `1 時間に ${limit} 件を超える作成は BUSY（${busy?.message}）`);
await db.query("update record_books set created_at = now() - interval '2 hours' where true");
assert((await failure(anon("select create_book('[]'::jsonb) as r"))) === null, "1 時間たてばまた作れる");
console.log("[sql] ⑥ creation cap OK");

// ==== ランキング（006）====
const TODAY = (await db.query<{ d: string }>("select to_char(jst_today(), 'YYYY-MM-DD') as d")).rows[0]!.d;
const TOMORROW = (await db.query<{ d: string }>("select to_char(jst_today() + 1, 'YYYY-MM-DD') as d")).rows[0]!.d;
for (const d of [TODAY, TOMORROW]) {
  await db.query("insert into puzzles (puzzle_date, spec, solution, answers) values ($1, '{}', $2, '{}')", [d, SOLUTION]);
}
// テスト用の NG 語を push --ng --sql と同じ形で入れる（本物の一覧は非公開リポにあり、ここには無い）
await db.query("insert into ng_words (word) select distinct fold_name(w) from unnest($1::text[]) w where fold_name(w) <> ''", [["だめご", "Spam"]]);

interface RankRow { rank: number; name: string; sec: number; reveals: number; checks: number; solved_at: string }
interface Ranking { date: string; today: string; total: number; rows: RankRow[]; me: (Partial<RankRow> & { name: string | null }) | null }
const mk = async (name: string | null = null): Promise<Book> => {
  const b = await anon<Book>("select create_book('[]'::jsonb) as r");
  if (name) await anon("select set_ranking_name($1, $2) as r", [b.code, name]);
  return b;
};
const openP = (code: string | null, date = TODAY) => anon<{ opened: boolean; named: boolean }>("select open_puzzle($1::date, $2) as r", [date, code]);
/** 開いた時刻を sec 秒前にずらす（＝その秒数かけて解いたことにする） */
const age = (b: Book, sec: number) =>
  db.query("update puzzle_opens set opened_at = now() - make_interval(secs => $2) where book_id = $1 and puzzle_date = $3", [b.book_id, sec, TODAY]);
const checkP = (b: Book, cells = SOLUTION, date = TODAY) => anon("select check_grid($1::date, $2, 0, $3) as r", [date, cells, b.code]);
const revealP = (b: Book, cell: number) => anon("select reveal_cell($1::date, $2, $3) as r", [TODAY, cell, b.code]);
const ranking = (code: string | null = null, date: string | null = null) => anon<Ranking>("select get_ranking($1::date, $2) as r", [date, code]);
const rowOf = async (name: string) => (await ranking()).rows.find((r) => r.name === name);
const entriesOf = async (b: Book) => Number((await db.query<{ n: number }>("select count(*)::int as n from ranking_entries where book_id = $1", [b.book_id])).rows[0]!.n);
/** opened_at を sec 秒前にして完答する（開く → ずらす → 答え合わせ） */
const solveIn = async (b: Book, sec: number, before: () => Promise<unknown> = async () => undefined) => {
  await openP(b.code);
  await age(b, sec);
  await before();
  await checkP(b);
};

// ---- ⑦ 新しい表・内部関数にも anon は直接触れない ----
const P0 = await mk("ケンサ");
for (const sql of [
  "select count(*) as r from puzzle_opens",
  `insert into puzzle_opens (book_id, puzzle_date) values ('${P0.book_id}', '${TODAY}')`,
  "select count(*) as r from ranking_entries",
  `insert into ranking_entries (book_id, puzzle_date, puzzle_version, opened_at, solved_at, sec, reveals, checks) values ('${P0.book_id}', '${TODAY}', 1, now(), now(), 99, 0, 1)`,
  "select count(*) as r from ng_words",
  "insert into ng_words (word) values ('テスト')",
  "select display_name as r from record_books limit 1",
  `update record_books set display_name = 'ノットリ' where id = '${P0.book_id}'`,
  `update record_books set ranking_banned = false where id = '${P0.book_id}'`,
]) {
  const f = await failure(anon(sql));
  assert(f?.code === DENIED, `anon で拒否: ${sql}（${f ? f.code : "通ってしまった"}）`);
}
for (const fn of ["ranking_min_sec()", "fold_name(text)", "normalize_ranking_name(text)", "ng_hit(text)", "ranking_entries_guard()"]) {
  const can = (await db.query<{ ok: boolean }>(`select has_function_privilege('anon', '${fn}', 'execute') as ok`)).rows[0]!.ok;
  assert(!can, `anon は内部関数 ${fn} を呼べない`);
}
for (const fn of ["open_puzzle(date, text)", "set_ranking_name(text, text)", "get_ranking(date, text)", "check_grid(date, text, int, text)"]) {
  const can = (await db.query<{ ok: boolean }>(`select has_function_privilege('anon', '${fn}', 'execute') as ok`)).rows[0]!.ok;
  assert(can, `anon は公開 RPC ${fn} を呼べる`);
}
console.log("[sql] ⑦ ranking lockdown OK");

// ---- ⑧ open_puzzle は今日の分だけ、最初の 1 回だけ。でたらめなコードは BAD_CODE ----
{
  const A = await mk();
  const opensOf = async (b: Book) => (await db.query<{ d: string; t: string }>(
    "select to_char(puzzle_date, 'YYYY-MM-DD') as d, opened_at::text as t from puzzle_opens where book_id = $1", [b.book_id])).rows;
  for (const d of [DATE, TOMORROW]) {
    const r = await openP(A.code, d);
    assert(r.opened === false, `今日以外（${d}）は開いた記録を作らない`);
  }
  assert((await opensOf(A)).length === 0, "昨日・明日を開いても行は増えない");
  const first = await openP(A.code);
  assert(first.opened === true && first.named === false, "今日は記録し、名前なしと返す");
  const t1 = (await opensOf(A))[0]!.t;
  await age(A, 50);
  const t2 = (await opensOf(A))[0]!.t;
  await openP(A.code);
  assert((await opensOf(A))[0]!.t === t2 && t1 !== t2, "2 回目に開いても最初の時刻は変わらない");
  for (const bad of [null, "0000000000000000", "ABC"]) {
    const f = await failure(openP(bad));
    assert(f?.message.includes("BAD_CODE") === true, `コード「${bad}」の open_puzzle は BAD_CODE（${f?.message}）`);
  }
  const B2 = await mk("ベツ");
  assert((await openP(B2.code)).named === true, "名前があれば named");
  assert((await opensOf(A)).length === 1, "別の記録帳が開いても自分の行は 1 つのまま");
}
console.log("[sql] ⑧ open_puzzle OK");

// ---- ⑨ 載る条件と、写した値が後から変わらないこと ----
{
  const P = await mk("サトウ");
  await solveIn(P, 120, async () => {
    await revealP(P, 0);
    await checkP(P, PARTIAL);
  });
  const row = await rowOf("サトウ");
  const s = (await db.query<{ reveals: number; checks: number }>("select reveals, checks from solves where book_id = $1 and puzzle_date = $2", [P.book_id, TODAY])).rows[0]!;
  assert(row !== undefined && row.reveals === 1 && row.checks === 2 && s.reveals === 1 && s.checks === 2, `完答した瞬間のヒント・答え合わせが写る（${JSON.stringify(row)}）`);
  assert(row!.sec >= 120 && row!.sec < 180, `タイムは開いた時刻からのサーバー計測（${row!.sec} 秒）`);
  await revealP(P, 1);
  await checkP(P);
  const later = await rowOf("サトウ");
  assert(JSON.stringify(later) === JSON.stringify(row) && (await entriesOf(P)) === 1, "完答後にヒント・答え合わせを重ねても順位の行は変わらない");
  const f = await failure(db.query("update ranking_entries set sec = 1 where book_id = $1", [P.book_id]));
  assert(f?.message.includes("RANKING_ENTRY_IMMUTABLE") === true, "ranking_entries は書いたら変えられない（オーナーでも）");

  // 名前なしでも写しは残り、名前を付けると同じ値で載る。消すと全部の日から消える
  const U = await mk();
  await solveIn(U, 100);
  assert((await entriesOf(U)) === 1 && !(await ranking()).rows.some((r) => r.sec === 100 && r.name === null), "名前なしは載らない");
  await anon("select set_ranking_name($1, $2) as r", [U.code, "ナナシ"]);
  assert((await rowOf("ナナシ"))?.sec !== undefined, "後から名前を付けると載る");
  await anon("select set_ranking_name($1, null) as r", [U.code]);
  assert((await rowOf("ナナシ")) === undefined, "名前を消すと消える");
  await anon("select set_ranking_name($1, $2) as r", [P.code, "サトウ2"]);
  assert((await rowOf("サトウ")) === undefined && (await rowOf("サトウ2"))?.sec === row!.sec, "名前を変えると表示も変わる（記録はそのまま）");

  // 載らないもの
  const Bn = await mk("バン");
  await solveIn(Bn, 100);
  await db.query("update record_books set ranking_banned = true where id = $1", [Bn.book_id]);
  assert((await rowOf("バン")) === undefined, "掲載停止は載らない");

  const F = await mk("ハヤスギ");
  await solveIn(F, 10);
  assert((await rowOf("ハヤスギ")) === undefined && (await entriesOf(F)) === 1, "30 秒未満は読むときに除く");
  assert((await ranking(F.code)).me?.rank === null, "30 秒未満の本人には rank が無い");

  const N = await mk("ヒラカズ");
  await checkP(N);
  await openP(N.code);
  await age(N, 100);
  await checkP(N);
  assert((await entriesOf(N)) === 0, "開かずに完答したら、後で開いて答え合わせしても載らない");

  const I = await anon<Book>("select create_book($1::jsonb) as r", [
    JSON.stringify([{ date: TODAY, cells: SOLUTION, checks: 1, reveals: 0, durationSec: 5, solvedAt: null }]),
  ]);
  await anon("select set_ranking_name($1, $2) as r", [I.code, "トリコミ"]);
  await solveIn(I, 100);
  assert((await entriesOf(I)) === 0, "create_book で取り込んだ今日の完答は、開いて答え合わせしても載らない");

  const S = await mk("シンク");
  await openP(S.code);
  await age(S, 100);
  await anon("select sync_results($1, $2::jsonb) as r", [S.code, JSON.stringify([{ date: TODAY, cells: SOLUTION, checks: 1, reveals: 0, durationSec: 5, solvedAt: null }])]);
  await checkP(S);
  assert((await entriesOf(S)) === 0, "開いた後に sync_results で完答を取り込んでも載らない");

  const Y = await mk("キノウ");
  await db.query("insert into puzzle_opens (book_id, puzzle_date, opened_at) values ($1, $2, now() - interval '1 hour')", [Y.book_id, DATE]);
  await checkP(Y, SOLUTION, DATE);
  assert((await entriesOf(Y)) === 0 && (await ranking(null, DATE)).total === 0, "過去の問題（0 時をまたいだ場合も）は載らない");

  const f2 = await failure(ranking(null, TOMORROW));
  assert(f2?.message.includes("PUZZLE_NOT_AVAILABLE") === true, "明日のランキングは見られない");

  await anon("select delete_book($1) as r", [P.code]);
  assert((await rowOf("サトウ2")) === undefined, "記録帳を削除すると消える");
}
console.log("[sql] ⑨ ranking eligibility OK");

// ---- ⑩ 並び: ヒント → 答え合わせ → タイム → 先に解いた（get_ranking の order by だけを見るので行を直接入れる）----
{
  const add = async (name: string, sec: number, reveals: number, checks: number, solvedSecAgo: number) => {
    const b = await mk(name);
    await db.query(
      `insert into ranking_entries (book_id, puzzle_date, puzzle_version, opened_at, solved_at, sec, reveals, checks)
       values ($1, $2, 1, now() - interval '1 hour', now() - make_interval(secs => $6), $3, $4, $5)`,
      [b.book_id, TODAY, sec, reveals, checks, solvedSecAgo],
    );
  };
  await add("ジュンA", 300, 0, 1, 50);
  await add("ジュンB", 100, 0, 2, 50);
  await add("ジュンC", 50, 1, 1, 50);
  await add("ジュンD", 200, 0, 1, 50);
  await add("ドウテン後", 200, 0, 1, 10);
  await add("ドウテン先", 200, 0, 1, 20);
  const names = (await ranking()).rows.map((r) => r.name).filter((n) => /^(ジュン|ドウテン)/.test(n));
  const want = ["ジュンD", "ドウテン先", "ドウテン後", "ジュンA", "ジュンB", "ジュンC"];
  assert(JSON.stringify(names) === JSON.stringify(want), `並びはヒント → 答え合わせ → タイム → 先に解いた（${names.join(" > ")}）`);
}
console.log("[sql] ⑩ ranking order OK");

// ---- ⑪ 上位 50 件と自分の行 ----
{
  await db.query(
    `with b as (
       insert into record_books (code_hash, display_name, created_at)
       select extensions.gen_random_bytes(32), 'モブ' || g, now() - interval '2 hours' from generate_series(1, 55) g
       returning id)
     insert into ranking_entries (book_id, puzzle_date, puzzle_version, opened_at, solved_at, sec, reveals, checks)
     select id, $1, 1, now() - interval '1 minute', now(), 40, 0, 1 from b`,
    [TODAY],
  );
  const W = await mk("ワタシ");
  await solveIn(W, 100, async () => {
    for (let c = 0; c < 5; c++) await revealP(W, c);
  });
  const r = await ranking(W.code);
  assert(r.rows.length === 50 && r.rows.every((x, i) => x.rank === i + 1), `rows は 1〜50 位の 50 件（${r.rows.length}）`);
  assert(r.total > 50 && r.me?.name === "ワタシ" && r.me.rank === r.total, `50 位より下の自分の順位も返る（${r.me?.rank} / ${r.total}）`);
  assert((await ranking()).me === null, "コードなしなら me は null");

  // ---- ⑫ 出力に id・コード・ハッシュが混ざらない ----
  const json = JSON.stringify(r);
  const ids = (await db.query<{ id: string; h: string }>("select id::text as id, encode(code_hash, 'hex') as h from record_books")).rows;
  assert(ids.every(({ id, h }) => !json.includes(id) && !json.includes(h)) && !json.includes(W.code), "get_ranking の出力に記録帳 id・ハッシュ・コードが無い");
  const keys = (o: object) => Object.keys(o).sort().join(",");
  assert(r.rows.every((x) => keys(x) === "checks,name,rank,reveals,sec,solved_at") && keys(r.me!) === "checks,name,rank,reveals,sec,solved_at",
    `行のキーは決めた 6 つだけ（${keys(r.rows[0]!)}）`);
}
console.log("[sql] ⑪⑫ top 50 / no ids OK");

// ---- ⑬ 名前の規則と NG 語（判定はサーバーだけ）----
{
  const X = await mk();
  const setName = (name: string | null, code = X.code) => anon<string | null>("select set_ranking_name($1, $2) as r", [code, name]);
  for (const bad of ["1234567890123", "a b", "a-b", "http://x", "😀", "<b>", "たろう。"]) {
    const f = await failure(setName(bad));
    assert(f?.message.includes("BAD_NAME") === true, `「${bad}」は BAD_NAME（${f?.message}）`);
  }
  for (const ng of ["ダメゴ", "ﾀﾞﾒｺﾞ", "ダーメーゴ", "ぼくだめごくん", "ＳＰＡＭ", "sPaM1"]) {
    const f = await failure(setName(ng));
    assert(f?.message.includes("NG_NAME") === true, `「${ng}」は NG_NAME（${f?.message}）`);
  }
  assert((await setName("ｻﾄｳ")) === "サトウ", "半角カナは全角にそろえて保存し、その値を返す");
  const Z = await mk();
  assert((await setName("サトウ", Z.code)) === "サトウ", "同じ名前は許す");
  assert((await setName(null)) === null && (await setName("   ")) === null, "null・空白だけは名前を消す");
  const stored = (await db.query<{ n: string | null }>("select display_name as n from record_books where id = $1", [X.book_id])).rows[0]!.n;
  assert(stored === null, "消した名前は null で残る");
  const f = await failure(setName("a b", "0000000000000000"));
  assert(f?.message.includes("BAD_CODE") === true, "コードの誤りを名前の誤りより先に返す");
  const raw = await failure(db.query("insert into ng_words (word) values ('だめ')"));
  assert(raw?.code === "23514", "fold_name を通していない NG 語は入らない");
}
console.log("[sql] ⑬ ranking names OK");

await db.close();
console.log("✅ sqltest passed");
