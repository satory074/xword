-- 005: Google ログインをやめ、匿名の「引き継ぎコード」で記録を残す。
--   前提: 004（reveal_slot 削除）を先に適用済み。auth.users / profiles / solves は 0 件（2026-11-14 確認）。
--   メール・氏名・画像は持たない。Supabase Auth も使わない（ダッシュボードで新規登録を停止する）。
--
-- 誰が何をできるか（この表を変えるときは scripts/sqltest.ts も直す）:
--   通す  誰でも              get_puzzle / list_puzzle_dates、check_grid・reveal_cell（コードなし＝何も記録しない）
--   通す  誰でも              create_book: 新しい記録帳とコードを作る。全体で 1 時間 book_limit_per_hour() 件まで（超えると BUSY）
--   通す  コードを持つ人      sync_results / コード付き check_grid・reveal_cell / rotate_code / delete_book
--                             （触れるのはそのコードの記録帳だけ）
--   拒否  誤ったコード        BAD_CODE
--   拒否  anon・authenticated record_books / solves の直接読み書き（権限なし＋RLS ポリシーなし）
--   拒否  anon・authenticated 内部関数（normalize_code / new_code / hash_code / book_for / import_items / book_rows など）
--
-- 引き継ぎコード: Crockford base32 の 16 文字 = 80 bit の乱数。作るのも正規化するのもサーバーだけ
--   （TS 側に正規化の鏡像を作らない）。DB には sha256(正規化したコード) だけを置く。
--   80 bit の乱数なのでハッシュから戻せず総当たりも現実的でない。だから遅いハッシュも試行回数制限も使わない。

-- ---- 0) 安全装置: 記録が 1 行でもあれば止める（列の付け替えは空の表が前提）----
do $$
begin
  if exists (select 1 from solves) or exists (select 1 from profiles) then
    raise exception '005: solves / profiles に行があります。移行手順を別に用意してください';
  end if;
end;
$$;

-- ---- 1) Supabase Auth とのつながりを外す ----
drop trigger if exists on_auth_user_created on auth.users;
drop function if exists handle_new_user();
drop function if exists sync_results(jsonb);
drop function if exists check_grid(date, text, int);
drop function if exists reveal_cell(date, int);
drop policy if exists "solves は本人のみ閲覧可" on solves;

-- ---- 2) 記録帳（人の代わり。個人を表す列を持たない）----
create table record_books (
  id uuid primary key default gen_random_uuid(),
  code_hash bytea not null unique check (length(code_hash) = 32), -- sha256(正規化したコード)
  created_at timestamptz not null default now()
);
create index idx_record_books_created on record_books (created_at);
alter table record_books enable row level security;
-- ポリシーは作らない。読み書きは下の SECURITY DEFINER 関数だけ

alter table solves drop constraint solves_user_id_fkey;
alter table solves rename column user_id to book_id;
alter table solves add constraint solves_book_id_fkey
  foreign key (book_id) references record_books (id) on delete cascade;
drop table profiles;

-- Supabase は public の表に anon / authenticated の全権限を既定で付ける。RLS に加えて権限も剥がす
revoke all on table record_books from public, anon, authenticated;
revoke all on table solves from public, anon, authenticated;

-- ---- 3) 内部関数 ----
create or replace function book_limit_per_hour()
returns int
language sql immutable
set search_path = public
as $$ select 60 $$;

-- 入力の揺れを吸収: 全角→半角（NFKC）、大文字化、英数字以外を除去、O→0・I/L→1（Crockford）
create or replace function normalize_code(p text)
returns text
language plpgsql immutable
security definer set search_path = public
as $$
declare
  v text;
begin
  v := regexp_replace(upper(normalize(coalesce(p, ''), NFKC)), '[^0-9A-Z]', '', 'g');
  v := translate(v, 'OIL', '011');
  if v !~ '^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{16}$' then
    raise exception 'BAD_CODE';
  end if;
  return v;
end;
$$;

create or replace function hash_code(p_code text)
returns bytea
language sql immutable
security definer set search_path = public
as $$
  select sha256(convert_to(normalize_code(p_code), 'UTF8'))
$$;

-- 1 バイト（0〜255 が一様）の下位 5 bit は 0〜31 が一様。16 文字 × 5 bit = 80 bit
create or replace function new_code()
returns text
language plpgsql volatile
security definer set search_path = public
as $$
declare
  c_alpha constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  v_bytes bytea := extensions.gen_random_bytes(16);
  v text := '';
begin
  for i in 0..15 loop
    v := v || substr(c_alpha, (get_byte(v_bytes, i) & 31) + 1, 1);
  end loop;
  return v;
end;
$$;

create or replace function book_for(p_code text)
returns uuid
language plpgsql stable
security definer set search_path = public
as $$
declare
  v_id uuid;
begin
  select id into v_id from record_books where code_hash = hash_code(p_code);
  if v_id is null then
    raise exception 'BAD_CODE';
  end if;
  return v_id;
end;
$$;

-- 端末保存の取り込み（旧 sync_results のループそのまま）。クライアントの「解けた」は信用せず再採点する
-- p_items: [{"date": "2026-11-10", "cells": "...49...", "checks": 2, "reveals": 0,
--            "durationSec": 312, "solvedAt": "2026-11-10T12:34:56Z"}, ...]
create or replace function import_items(p_book uuid, p_items jsonb)
returns void
language plpgsql
security definer set search_path = public
as $$
declare
  v_item jsonb;
  v_date date;
  v_p puzzles%rowtype;
  v_cells text;
  v_mask text;
  v_correct int;
  v_total int;
  v_solved boolean;
  v_checks int;
  v_reveals int;
  v_dur int;
  v_solved_at timestamptz;
  v_existing solves%rowtype;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'INVALID_CELLS';
  end if;
  if jsonb_array_length(p_items) > 400 then
    raise exception 'TOO_MANY_ITEMS';
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    begin
      v_date := (v_item ->> 'date')::date;
      if v_date is null or v_date > jst_today() then
        continue;
      end if;
      select * into v_p from puzzles where puzzle_date = v_date;
      if not found then
        continue;
      end if;
      v_cells := normalize_cells(v_item ->> 'cells');
      select mask, correct, total into v_mask, v_correct, v_total from score_cells(v_p.solution, v_cells);
      v_solved := v_correct = v_total;
      v_checks := greatest(1, least(coalesce((v_item ->> 'checks')::int, 1), check_limit()));
      v_reveals := greatest(0, least(coalesce((v_item ->> 'reveals')::int, 0), 49));
      v_dur := greatest(0, least(coalesce((v_item ->> 'durationSec')::int, 0), 86400));
      v_solved_at := case
        when v_solved then least(
          greatest(coalesce((v_item ->> 'solvedAt')::timestamptz, now()),
                   (v_date::timestamp at time zone 'Asia/Tokyo')),
          now())
        else null end;

      select * into v_existing from solves where book_id = p_book and puzzle_date = v_date for update;
      if not found then
        insert into solves (book_id, puzzle_date, puzzle_version, cells, correct_cells, total_cells,
                            solved, checks, reveals, duration_sec, solved_at, synced_from_local)
        values (p_book, v_date, v_p.version, v_cells, v_correct, v_total,
                v_solved, v_checks, v_reveals, v_dur, v_solved_at, true);
      elsif v_existing.puzzle_version <> v_p.version
            or solve_better(v_solved, v_reveals, v_checks, v_correct, v_dur, v_existing) then
        update solves set
          puzzle_version = v_p.version, cells = v_cells, correct_cells = v_correct, total_cells = v_total,
          solved = v_solved, checks = v_checks, reveals = v_reveals, duration_sec = v_dur,
          solved_at = v_solved_at, synced_from_local = true, updated_at = now()
        where book_id = p_book and puzzle_date = v_date;
      end if;
    exception
      when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then
        continue; -- 壊れた項目は読み飛ばす
      when raise_exception then
        continue; -- INVALID_CELLS など
    end;
  end loop;
end;
$$;

create or replace function book_rows(p_book uuid)
returns jsonb
language sql stable
security definer set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'puzzle_date', to_char(s.puzzle_date, 'YYYY-MM-DD'), 'cells', s.cells,
    'correct_cells', s.correct_cells, 'total_cells', s.total_cells, 'solved', s.solved,
    'checks', s.checks, 'reveals', s.reveals, 'duration_sec', s.duration_sec,
    'solved_at', s.solved_at) order by s.puzzle_date desc), '[]'::jsonb)
  from solves s where s.book_id = p_book
$$;

-- ---- 4) 公開 RPC: 記録帳 ----

-- 新しい記録帳を作り、端末の記録を取り込んで、コードを 1 度だけ平文で返す
create or replace function create_book(p_items jsonb default '[]'::jsonb)
returns jsonb
language plpgsql
security definer set search_path = public
as $$
declare
  v_code text;
  v_id uuid;
begin
  if (select count(*) from record_books where created_at > now() - interval '1 hour') >= book_limit_per_hour() then
    raise exception 'BUSY';
  end if;
  v_code := new_code();
  insert into record_books (code_hash) values (hash_code(v_code)) returning id into v_id;
  perform import_items(v_id, coalesce(p_items, '[]'::jsonb));
  return jsonb_build_object('book_id', v_id, 'code', v_code, 'solves', book_rows(v_id));
end;
$$;

-- コードの記録帳へ端末の記録を合流し、確定した全行を返す（別端末でのコード入力と、起動時の同期を兼ねる）
-- code は正規化して返す（入力された「k7qd-2mxp…」を端末には正規形で保存させる。TS 側に正規化を持たないため）
create or replace function sync_results(p_code text, p_items jsonb default '[]'::jsonb)
returns jsonb
language plpgsql
security definer set search_path = public
as $$
declare
  v_id uuid := book_for(p_code);
begin
  perform import_items(v_id, coalesce(p_items, '[]'::jsonb));
  return jsonb_build_object('book_id', v_id, 'code', normalize_code(p_code), 'solves', book_rows(v_id));
end;
$$;

-- 新しいコードに替える。古いコードはこの時点で使えなくなる
create or replace function rotate_code(p_code text)
returns text
language plpgsql
security definer set search_path = public
as $$
declare
  v_id uuid := book_for(p_code);
  v_new text := new_code();
begin
  update record_books set code_hash = hash_code(v_new) where id = v_id;
  return v_new;
end;
$$;

-- 記録帳ごと消す（solves は on delete cascade）
create or replace function delete_book(p_code text)
returns boolean
language plpgsql
security definer set search_path = public
as $$
declare
  v_id uuid := book_for(p_code);
begin
  delete from record_books where id = v_id;
  return true;
end;
$$;

-- ---- 5) 答え合わせ・ヒント（コードがあればその記録帳に記録。なければ何も書かない）----
-- 旧クライアントの名前付き呼び出し {p_date, p_cells, p_duration_sec} も p_code の既定値で通る

create or replace function check_grid(p_date date, p_cells text, p_duration_sec int default 0, p_code text default null)
returns jsonb
language plpgsql
security definer set search_path = public
as $$
declare
  v_book uuid := case when p_code is null then null else book_for(p_code) end;
  v_p puzzles%rowtype;
  v_cells text;
  v_mask text;
  v_correct int;
  v_total int;
  v_solved boolean;
  v_checks int := null;
  v_existing solves%rowtype;
  v_dur int := greatest(0, least(coalesce(p_duration_sec, 0), 86400));
begin
  if p_date is null or p_date > jst_today() then
    raise exception 'PUZZLE_NOT_AVAILABLE';
  end if;
  select * into v_p from puzzles where puzzle_date = p_date;
  if not found then
    raise exception 'PUZZLE_NOT_FOUND';
  end if;
  v_cells := normalize_cells(p_cells);
  select mask, correct, total into v_mask, v_correct, v_total from score_cells(v_p.solution, v_cells);
  v_solved := v_correct = v_total;

  if v_book is not null then
    select * into v_existing from solves where book_id = v_book and puzzle_date = p_date for update;
    if found and v_existing.puzzle_version = v_p.version and v_existing.checks >= check_limit() then
      raise exception 'CHECK_LIMIT';
    end if;
    insert into solves (book_id, puzzle_date, puzzle_version, cells, correct_cells, total_cells,
                        solved, checks, reveals, duration_sec, solved_at)
    values (v_book, p_date, v_p.version, v_cells, v_correct, v_total,
            v_solved, 1, 0, v_dur, case when v_solved then now() end)
    on conflict (book_id, puzzle_date) do update set
      puzzle_version = excluded.puzzle_version,
      cells = case when solves.puzzle_version <> excluded.puzzle_version or not solves.solved
                   then excluded.cells else solves.cells end,
      correct_cells = case when solves.puzzle_version <> excluded.puzzle_version or not solves.solved
                   then excluded.correct_cells else solves.correct_cells end,
      total_cells = excluded.total_cells,
      solved = case when solves.puzzle_version <> excluded.puzzle_version
                   then excluded.solved else solves.solved or excluded.solved end,
      checks = case when solves.puzzle_version <> excluded.puzzle_version then 1 else solves.checks + 1 end,
      reveals = case when solves.puzzle_version <> excluded.puzzle_version then 0 else solves.reveals end,
      duration_sec = case when solves.puzzle_version <> excluded.puzzle_version or not solves.solved
                   then excluded.duration_sec else solves.duration_sec end,
      solved_at = case when solves.puzzle_version <> excluded.puzzle_version
                   then excluded.solved_at else coalesce(solves.solved_at, excluded.solved_at) end,
      synced_from_local = case when solves.puzzle_version <> excluded.puzzle_version then false else solves.synced_from_local end,
      updated_at = now()
    returning checks into v_checks;
  end if;

  return jsonb_build_object('mask', v_mask, 'correct', v_correct, 'total', v_total,
                            'solved', v_solved, 'checks', v_checks);
end;
$$;

create or replace function reveal_cell(p_date date, p_cell int, p_code text default null)
returns text
language plpgsql
security definer set search_path = public
as $$
declare
  v_book uuid := case when p_code is null then null else book_for(p_code) end;
  v_p puzzles%rowtype;
  v_ch text;
  v_total int;
begin
  if p_date is null or p_date > jst_today() then
    raise exception 'PUZZLE_NOT_AVAILABLE';
  end if;
  if p_cell is null or p_cell < 0 or p_cell > 48 then
    raise exception 'INVALID_CELL';
  end if;
  select * into v_p from puzzles where puzzle_date = p_date;
  if not found then
    raise exception 'PUZZLE_NOT_FOUND';
  end if;
  v_ch := substr(v_p.solution, p_cell + 1, 1);
  if v_ch is null or v_ch = '' or v_ch = '#' then
    raise exception 'INVALID_CELL';
  end if;

  if v_book is not null then
    v_total := length(replace(v_p.solution, '#', ''));
    insert into solves (book_id, puzzle_date, puzzle_version, cells, correct_cells, total_cells,
                        solved, checks, reveals)
    values (v_book, p_date, v_p.version, regexp_replace(v_p.solution, '[^#]', '_', 'g'), 0, v_total,
            false, 0, 1)
    on conflict (book_id, puzzle_date) do update set
      puzzle_version = excluded.puzzle_version,
      cells = case when solves.puzzle_version <> excluded.puzzle_version then excluded.cells else solves.cells end,
      correct_cells = case when solves.puzzle_version <> excluded.puzzle_version then 0 else solves.correct_cells end,
      solved = case when solves.puzzle_version <> excluded.puzzle_version then false else solves.solved end,
      checks = case when solves.puzzle_version <> excluded.puzzle_version then 0 else solves.checks end,
      reveals = case when solves.puzzle_version <> excluded.puzzle_version then 1 else solves.reveals + 1 end,
      solved_at = case when solves.puzzle_version <> excluded.puzzle_version then null else solves.solved_at end,
      updated_at = now();
  end if;
  return v_ch;
end;
$$;

-- ---- 6) 権限: 既定の execute を外し、公開 RPC だけ付け直す ----
revoke execute on function book_limit_per_hour() from public, anon, authenticated;
revoke execute on function normalize_code(text) from public, anon, authenticated;
revoke execute on function hash_code(text) from public, anon, authenticated;
revoke execute on function new_code() from public, anon, authenticated;
revoke execute on function book_for(text) from public, anon, authenticated;
revoke execute on function import_items(uuid, jsonb) from public, anon, authenticated;
revoke execute on function book_rows(uuid) from public, anon, authenticated;

revoke execute on function create_book(jsonb) from public;
grant execute on function create_book(jsonb) to anon, authenticated;
revoke execute on function sync_results(text, jsonb) from public;
grant execute on function sync_results(text, jsonb) to anon, authenticated;
revoke execute on function rotate_code(text) from public;
grant execute on function rotate_code(text) to anon, authenticated;
revoke execute on function delete_book(text) from public;
grant execute on function delete_book(text) to anon, authenticated;
revoke execute on function check_grid(date, text, int, text) from public;
grant execute on function check_grid(date, text, int, text) to anon, authenticated;
revoke execute on function reveal_cell(date, int, text) from public;
grant execute on function reveal_cell(date, int, text) to anon, authenticated;

comment on table record_books is '引き継ぎコードの記録帳。個人を表す列を持たない（コードは sha256 のみ）';
comment on column solves.book_id is 'record_books.id（005 まではユーザー id）';
