// SQL のテスト: PGlite（プロセス内の Postgres）を Supabase に似せて、supabase/migrations/*.sql を本物のまま流す。
// 実行: npx tsx scripts/sqltest.ts（Supabase には一切接続しない）
// 不変条件（005 の「誰が何をできるか」）:
//   ①コード A では記録帳 B を読めず書けない。でたらめなコードは BAD_CODE
//   ②DB のどこにもコードの平文が残らない
//   ③anon は表を直接読み書きできず、内部関数も呼べない。問題の解答も直接は読めない
//   ④コードなしの答え合わせ・ヒントは何も記録しない（旧クライアントの呼び方も通る）
//   ⑤作り直した旧コード・削除した記録帳のコードは BAD_CODE になり、削除で記録も消える
//   ⑥記録帳の作成は 1 時間の上限を超えると BUSY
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

await db.close();
console.log("✅ sqltest passed");
