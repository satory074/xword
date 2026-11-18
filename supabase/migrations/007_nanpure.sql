-- 007: ナンプレ（9×9、1 日 1 問）。クロスワードの表・RPC には触れない（記録帳 record_books だけ共有する）。
--   前提: 006（ランキング）を適用済み。本番では 008_nanpure の名前で当てる（番号が 1 つずれている）。
--
-- 誰が何をできるか（ナンプレの分。クロスワードの分は 006 の冒頭。変えるときは scripts/sqltest.ts も直す）:
--   通す  誰でも               nanpure_get_puzzle(日付): JST 今日以前の手がかりと段階だけを返す（解答は返さない）
--   通す  誰でも               nanpure_list_dates: 公開済みの日付と段階、登録済みの最終日
--   通す  誰でも               コードなしの nanpure_check（採点だけ）・nanpure_hint（盤面の誤りの確認だけ）。何も記録しない
--   通す  誰でも               nanpure_ranking(日付): 上位 50 件と人数。中身は名前・タイム・ヒント数・答え合わせ数・解いた時刻だけ
--   通す  コードを持つ人       コード付き nanpure_check: 記録する。今日の問題をこの呼び出しで初めて完答し、今日開いた記録があれば
--                              ランキングへ 1 回だけ写す（30 秒未満は get の時点で載せない。クロスワードと同じ）
--   通す  コードを持つ人       コード付き nanpure_hint: ヒント数を 1 増やす（nanpure_hint_limit() まで。完答後は数えない）
--   通す  コードを持つ人       nanpure_open(今日): その日に最初に開いた時刻を 1 回だけ残す（今日以外の日付は何もしない）
--   通す  コードを持つ人       nanpure_sync: 端末の記録を合流し（サーバーが再採点する）、確定した全行を返す
--   通す  コードを持つ人       nanpure_ranking(日付, コード): 上の内容に加えて自分の行
--   拒否  誤ったコード         BAD_CODE
--   拒否  手がかりと違う数字   INVALID_CELLS（81 文字の 0〜9 でない盤面も）
--   拒否  未来の日付           PUZZLE_NOT_AVAILABLE
--   拒否  anon・authenticated  nanpure_puzzles / nanpure_solves / nanpure_opens / nanpure_ranking_entries の直接読み書き
--                              （権限なし＋RLS ポリシーなし）と、内部関数（nanpure_givens_ok / nanpure_score / nanpure_hint_limit /
--                              nanpure_better / nanpure_import_items / nanpure_book_rows / nanpure_puzzles_guard）
--   管理  オーナー（SQL だけ） 名前を消す・掲載停止は record_books の列（クロスワードと共通なので、両方のゲームに効く）
--
-- 公開済み（JST 今日以前）の問題は、手がかり・段階・解答・日付のどれも変えられず、消せない（トリガー。service role でも不可）。
--   変えられないので版（version）の列は持たない。未来日は solves を持てない（nanpure_check が拒否する）ので、作り直しても記録と食い違わない。
-- 並び: ヒントが少ない → 答え合わせが少ない → タイムが短い → 先に解いた（solve_better / betterSolve / get_ranking と同じ順。4 箇所の鏡像）。
-- 防げないこと: 手がかりがあれば、どんな解答ソフトでも答えが出る（解答をサーバーに置くのは、ページから読めなくするためだけ）。
--   コードなしで先に解いてから打ち込めば短いタイムが作れる。ランキングは「ゆるい自己申告」と割り切り、荒らしは掲載停止で対処する。

-- ---- 0) 既存の穴を塞ぐ: puzzles（クロスワード）だけ、Supabase の既定の表の権限が anon / authenticated に残っていた ----
--   RLS が有効でポリシーが無いので、これまでも読み書きは全部拒否されていた（2026-11-18 に本番で権限と RLS を確認）。
--   ほかの表と同じく権限も剥がす（多重の守り）。クロスワードの RPC はすべて SECURITY DEFINER なので動作は変わらない
revoke all on table puzzles from public, anon, authenticated;

-- ---- 1) 内部関数（表の check 制約が使うので先に作る）----

-- 盤面 p_cells の手がかりのマスが、手がかり p_givens と同じ数字か（どちらも 81 文字の 0〜9。'0' は空欄）
create or replace function nanpure_givens_ok(p_givens text, p_cells text)
returns boolean
language sql immutable
security definer set search_path = public
as $$
  select coalesce(p_givens ~ '^[0-9]{81}$' and p_cells ~ '^[0-9]{81}$', false)
     and not exists (
       select 1 from generate_series(1, 81) i
       where substr(p_givens, i, 1) <> '0' and substr(p_givens, i, 1) <> substr(p_cells, i, 1))
$$;

-- 1 問あたりのヒント数の上限（3 段 × 81 マス）。ヒントは答えを総当たりで探る道具にならない（手がかりから答えは出る）ので、
-- 拒否はせず数えるのを止めるだけ
create or replace function nanpure_hint_limit()
returns int
language sql immutable
set search_path = public
as $$ select 243 $$;

-- ---- 2) 表 ----

create table nanpure_puzzles (
  puzzle_date date primary key,
  givens text not null check (givens ~ '^[0-9]{81}$'),
  level smallint not null check (level between 1 and 4),
  solution text not null check (solution ~ '^[1-9]{81}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint nanpure_givens_match check (nanpure_givens_ok(givens, solution))
);

create table nanpure_solves (
  book_id uuid not null references record_books (id) on delete cascade,
  puzzle_date date not null references nanpure_puzzles (puzzle_date),
  cells text not null check (cells ~ '^[0-9]{81}$'),
  correct_cells int not null default 0,
  total_cells int not null default 0,
  solved boolean not null default false,
  checks int not null default 0,
  reveals int not null default 0, -- ヒントを押した回数（列名はクロスワードの solves と揃える）
  duration_sec int not null default 0,
  solved_at timestamptz,
  synced_from_local boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (book_id, puzzle_date)
);
create index idx_nanpure_solves_date on nanpure_solves (puzzle_date);

create table nanpure_opens (
  book_id uuid not null references record_books (id) on delete cascade,
  puzzle_date date not null references nanpure_puzzles (puzzle_date),
  opened_at timestamptz not null default now(),
  primary key (book_id, puzzle_date)
);

create table nanpure_ranking_entries (
  book_id uuid not null references record_books (id) on delete cascade,
  puzzle_date date not null references nanpure_puzzles (puzzle_date),
  opened_at timestamptz not null,
  solved_at timestamptz not null,
  sec int not null check (sec >= 0),
  reveals int not null,
  checks int not null,
  primary key (book_id, puzzle_date)
);
create index idx_nanpure_ranking_entries_date on nanpure_ranking_entries (puzzle_date);

alter table nanpure_puzzles enable row level security;
alter table nanpure_solves enable row level security;
alter table nanpure_opens enable row level security;
alter table nanpure_ranking_entries enable row level security;
-- ポリシーは作らない。読み書きは下の SECURITY DEFINER 関数だけ
revoke all on table nanpure_puzzles from public, anon, authenticated;
revoke all on table nanpure_solves from public, anon, authenticated;
revoke all on table nanpure_opens from public, anon, authenticated;
revoke all on table nanpure_ranking_entries from public, anon, authenticated;

-- 公開済みの問題は変えない・消さない
create or replace function nanpure_puzzles_guard()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.puzzle_date <= jst_today() then
      raise exception 'PUZZLE_PUBLISHED_IMMUTABLE';
    end if;
    return old;
  end if;
  if new.puzzle_date is distinct from old.puzzle_date then
    raise exception 'PUZZLE_DATE_IMMUTABLE';
  end if;
  if old.puzzle_date <= jst_today()
     and (new.givens, new.level, new.solution) is distinct from (old.givens, old.level, old.solution) then
    raise exception 'PUZZLE_PUBLISHED_IMMUTABLE';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger nanpure_puzzles_published
  before update or delete on nanpure_puzzles
  for each row execute function nanpure_puzzles_guard();

-- 写したランキングの行は変えない（006 の ranking_entries_guard を使う。削除は通す）
create trigger nanpure_ranking_entries_immutable
  before update on nanpure_ranking_entries
  for each row execute function ranking_entries_guard();

-- ---- 3) 内部関数: 採点・記録の良し悪し・取り込み ----

-- 採点。src/lib/nanpure/score.ts の scoreNanpure の鏡像（sqltest がランダムな盤面で突き合わせる）。
-- mask 81 文字: 'g' 手がかり / '1' 正解 / '0' 誤り / '_' 空欄。total は手がかり以外のマスの数
create or replace function nanpure_score(p_solution text, p_givens text, p_cells text)
returns table (mask text, correct int, total int)
language plpgsql immutable
security definer set search_path = public
as $$
declare
  v_g text;
  v_ch text;
begin
  if not nanpure_givens_ok(p_givens, p_cells) then
    raise exception 'INVALID_CELLS';
  end if;
  mask := '';
  correct := 0;
  total := 0;
  for i in 1..81 loop
    v_g := substr(p_givens, i, 1);
    v_ch := substr(p_cells, i, 1);
    if v_g <> '0' then
      mask := mask || 'g';
    else
      total := total + 1;
      if v_ch = '0' then
        mask := mask || '_';
      elsif v_ch = substr(p_solution, i, 1) then
        mask := mask || '1';
        correct := correct + 1;
      else
        mask := mask || '0';
      end if;
    end if;
  end loop;
  return next;
end;
$$;

-- 記録の良し悪し（solve_better と同じ順。src/lib/storage.ts betterSolve の鏡像）
create or replace function nanpure_better(
  c_solved boolean, c_reveals int, c_checks int, c_correct int, c_duration int, e nanpure_solves
)
returns boolean
language sql immutable
security definer set search_path = public
as $$
  select row(c_solved, -c_reveals, -c_checks, c_correct, -c_duration)
       > row(e.solved, -e.reveals, -e.checks, e.correct_cells, -e.duration_sec)
$$;

-- 端末の記録の取り込み（005 の import_items と同じ流れ）。クライアントの「解けた」は信用せず再採点する。
-- 手がかりと違う盤面・壊れた項目・未来日・未登録日は読み飛ばす
create or replace function nanpure_import_items(p_book uuid, p_items jsonb)
returns void
language plpgsql
security definer set search_path = public
as $$
declare
  v_item jsonb;
  v_date date;
  v_p nanpure_puzzles%rowtype;
  v_cells text;
  v_mask text;
  v_correct int;
  v_total int;
  v_solved boolean;
  v_checks int;
  v_reveals int;
  v_dur int;
  v_solved_at timestamptz;
  v_existing nanpure_solves%rowtype;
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
      select * into v_p from nanpure_puzzles where puzzle_date = v_date;
      if not found then
        continue;
      end if;
      v_cells := v_item ->> 'cells';
      select mask, correct, total into v_mask, v_correct, v_total from nanpure_score(v_p.solution, v_p.givens, v_cells);
      v_solved := v_correct = v_total;
      v_checks := greatest(1, least(coalesce((v_item ->> 'checks')::int, 1), check_limit()));
      v_reveals := greatest(0, least(coalesce((v_item ->> 'reveals')::int, 0), nanpure_hint_limit()));
      v_dur := greatest(0, least(coalesce((v_item ->> 'durationSec')::int, 0), 86400));
      v_solved_at := case
        when v_solved then least(
          greatest(coalesce((v_item ->> 'solvedAt')::timestamptz, now()),
                   (v_date::timestamp at time zone 'Asia/Tokyo')),
          now())
        else null end;

      select * into v_existing from nanpure_solves where book_id = p_book and puzzle_date = v_date for update;
      if not found then
        insert into nanpure_solves (book_id, puzzle_date, cells, correct_cells, total_cells,
                                    solved, checks, reveals, duration_sec, solved_at, synced_from_local)
        values (p_book, v_date, v_cells, v_correct, v_total,
                v_solved, v_checks, v_reveals, v_dur, v_solved_at, true);
      elsif nanpure_better(v_solved, v_reveals, v_checks, v_correct, v_dur, v_existing) then
        update nanpure_solves set
          cells = v_cells, correct_cells = v_correct, total_cells = v_total,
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

create or replace function nanpure_book_rows(p_book uuid)
returns jsonb
language sql stable
security definer set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'puzzle_date', to_char(s.puzzle_date, 'YYYY-MM-DD'), 'cells', s.cells,
    'correct_cells', s.correct_cells, 'total_cells', s.total_cells, 'solved', s.solved,
    'checks', s.checks, 'reveals', s.reveals, 'duration_sec', s.duration_sec,
    'solved_at', s.solved_at) order by s.puzzle_date desc), '[]'::jsonb)
  from nanpure_solves s where s.book_id = p_book
$$;

-- ---- 4) 公開 RPC ----

-- 問題（手がかりと段階だけ。p_date が null なら JST 今日）。未登録なら puzzle は null
create or replace function nanpure_get_puzzle(p_date date default null)
returns jsonb
language plpgsql stable
security definer set search_path = public
as $$
declare
  v_date date := coalesce(p_date, jst_today());
  v_p nanpure_puzzles%rowtype;
begin
  if v_date > jst_today() then
    raise exception 'PUZZLE_NOT_AVAILABLE';
  end if;
  select * into v_p from nanpure_puzzles where puzzle_date = v_date;
  return jsonb_build_object(
    'date', to_char(v_date, 'YYYY-MM-DD'),
    'puzzle', case when v_p.puzzle_date is null then null else jsonb_build_object(
      'date', to_char(v_p.puzzle_date, 'YYYY-MM-DD'), 'givens', v_p.givens, 'level', v_p.level) end);
end;
$$;

-- 公開済みの日付（新しい順）と段階、登録済みの最終日（補充の目安）
create or replace function nanpure_list_dates()
returns jsonb
language sql stable
security definer set search_path = public
as $$
  select jsonb_build_object(
    'dates', coalesce((
      select jsonb_agg(to_char(puzzle_date, 'YYYY-MM-DD') order by puzzle_date desc)
      from nanpure_puzzles where puzzle_date <= jst_today()
    ), '[]'::jsonb),
    'levels', coalesce((
      select jsonb_object_agg(to_char(puzzle_date, 'YYYY-MM-DD'), level)
      from nanpure_puzzles where puzzle_date <= jst_today()
    ), '{}'::jsonb),
    'latest', (select to_char(max(puzzle_date), 'YYYY-MM-DD') from nanpure_puzzles),
    'today', to_char(jst_today(), 'YYYY-MM-DD')
  )
$$;

-- 答え合わせ。コードがあればその記録帳に記録し、今日の初めての完答をランキングへ写す（006 の check_grid と同じ流れ）
create or replace function nanpure_check(p_date date, p_cells text, p_duration_sec int default 0, p_code text default null)
returns jsonb
language plpgsql
security definer set search_path = public
as $$
declare
  v_book uuid := case when p_code is null then null else book_for(p_code) end;
  v_p nanpure_puzzles%rowtype;
  v_mask text;
  v_correct int;
  v_total int;
  v_solved boolean;
  v_checks int := null;
  v_reveals int;
  v_was_solved boolean;
  v_existing nanpure_solves%rowtype;
  v_dur int := greatest(0, least(coalesce(p_duration_sec, 0), 86400));
begin
  if p_date is null or p_date > jst_today() then
    raise exception 'PUZZLE_NOT_AVAILABLE';
  end if;
  select * into v_p from nanpure_puzzles where puzzle_date = p_date;
  if not found then
    raise exception 'PUZZLE_NOT_FOUND';
  end if;
  select mask, correct, total into v_mask, v_correct, v_total from nanpure_score(v_p.solution, v_p.givens, p_cells);
  v_solved := v_correct = v_total;

  if v_book is not null then
    select * into v_existing from nanpure_solves where book_id = v_book and puzzle_date = p_date for update;
    v_was_solved := found and v_existing.solved;
    if found and v_existing.checks >= check_limit() then
      raise exception 'CHECK_LIMIT';
    end if;
    insert into nanpure_solves (book_id, puzzle_date, cells, correct_cells, total_cells,
                                solved, checks, reveals, duration_sec, solved_at)
    values (v_book, p_date, p_cells, v_correct, v_total,
            v_solved, 1, 0, v_dur, case when v_solved then now() end)
    on conflict (book_id, puzzle_date) do update set
      cells = case when nanpure_solves.solved then nanpure_solves.cells else excluded.cells end,
      correct_cells = case when nanpure_solves.solved then nanpure_solves.correct_cells else excluded.correct_cells end,
      total_cells = excluded.total_cells,
      solved = nanpure_solves.solved or excluded.solved,
      checks = nanpure_solves.checks + 1,
      duration_sec = case when nanpure_solves.solved then nanpure_solves.duration_sec else excluded.duration_sec end,
      solved_at = coalesce(nanpure_solves.solved_at, excluded.solved_at),
      updated_at = now()
    returning checks, reveals into v_checks, v_reveals;

    -- 今日の問題を、この呼び出しで初めて完答し、今日開いた記録があるときだけ 1 回写す
    if v_solved and not v_was_solved and p_date = jst_today() then
      insert into nanpure_ranking_entries (book_id, puzzle_date, opened_at, solved_at, sec, reveals, checks)
      select v_book, p_date, o.opened_at, now(),
             greatest(0, floor(extract(epoch from now() - o.opened_at)))::int, v_reveals, v_checks
      from nanpure_opens o
      where o.book_id = v_book and o.puzzle_date = p_date
      on conflict (book_id, puzzle_date) do nothing;
    end if;
  end if;

  return jsonb_build_object('mask', v_mask, 'correct', v_correct, 'total', v_total,
                            'solved', v_solved, 'checks', v_checks);
end;
$$;

-- ヒントの前の確認: 盤面の誤り（mask の '0'）を返す。コードがあればヒント数を 1 増やす（上限まで。完答後は数えない）。
-- 技法の手順そのものは端末が計算する（手がかりと、ここで正しいと確かめた数字から。src/lib/nanpure/hint.ts）
create or replace function nanpure_hint(p_date date, p_cells text, p_code text default null)
returns jsonb
language plpgsql
security definer set search_path = public
as $$
declare
  v_book uuid := case when p_code is null then null else book_for(p_code) end;
  v_p nanpure_puzzles%rowtype;
  v_mask text;
  v_correct int;
  v_total int;
  v_hints int := null;
begin
  if p_date is null or p_date > jst_today() then
    raise exception 'PUZZLE_NOT_AVAILABLE';
  end if;
  select * into v_p from nanpure_puzzles where puzzle_date = p_date;
  if not found then
    raise exception 'PUZZLE_NOT_FOUND';
  end if;
  select mask, correct, total into v_mask, v_correct, v_total from nanpure_score(v_p.solution, v_p.givens, p_cells);

  if v_book is not null then
    insert into nanpure_solves (book_id, puzzle_date, cells, correct_cells, total_cells, solved, checks, reveals)
    values (v_book, p_date, p_cells, v_correct, v_total, false, 0, 1)
    on conflict (book_id, puzzle_date) do update set
      reveals = case when nanpure_solves.solved then nanpure_solves.reveals
                     else least(nanpure_solves.reveals + 1, nanpure_hint_limit()) end,
      updated_at = now()
    returning reveals into v_hints;
  end if;

  return jsonb_build_object('mask', v_mask,
                            'wrong', length(v_mask) - length(replace(v_mask, '0', '')),
                            'hints', v_hints);
end;
$$;

-- 今日の問題を開いた。その記録帳・その日で最初の 1 回だけ時刻を残す。今日以外の日付は何もしない（006 の open_puzzle と同じ）
create or replace function nanpure_open(p_date date, p_code text)
returns jsonb
language plpgsql
security definer set search_path = public
as $$
declare
  v_book uuid := book_for(p_code);
  v_opened boolean := false;
begin
  if p_date = jst_today() and exists (select 1 from nanpure_puzzles where puzzle_date = p_date) then
    insert into nanpure_opens (book_id, puzzle_date) values (v_book, p_date)
    on conflict (book_id, puzzle_date) do nothing;
    v_opened := true;
  end if;
  return jsonb_build_object(
    'opened', v_opened,
    'named', (select display_name is not null from record_books where id = v_book));
end;
$$;

-- その日のランキング（p_date が null なら今日）。006 の get_ranking と同じ形・同じ条件・同じ並び
create or replace function nanpure_ranking(p_date date default null, p_code text default null)
returns jsonb
language plpgsql stable
security definer set search_path = public
as $$
declare
  v_date date := coalesce(p_date, jst_today());
  v_book uuid := case when p_code is null then null else book_for(p_code) end;
  v_result jsonb;
begin
  if v_date > jst_today() then
    raise exception 'PUZZLE_NOT_AVAILABLE';
  end if;
  with ranked as (
    select r.book_id, b.display_name as name, r.sec, r.reveals, r.checks, r.solved_at,
           row_number() over (order by r.reveals, r.checks, r.sec, r.solved_at, r.book_id) as rank
    from nanpure_ranking_entries r
    join record_books b on b.id = r.book_id
    where r.puzzle_date = v_date
      and b.display_name is not null
      and not b.ranking_banned
      and r.sec >= ranking_min_sec()
  )
  select jsonb_build_object(
    'date', to_char(v_date, 'YYYY-MM-DD'),
    'today', to_char(jst_today(), 'YYYY-MM-DD'),
    'total', (select count(*) from ranked),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'rank', k.rank, 'name', k.name, 'sec', k.sec, 'reveals', k.reveals, 'checks', k.checks,
        'solved_at', k.solved_at) order by k.rank)
      from ranked k where k.rank <= 50), '[]'::jsonb),
    'me', case when v_book is null then null else (
      select jsonb_build_object(
        'name', b.display_name, 'rank', k.rank, 'sec', k.sec, 'reveals', k.reveals, 'checks', k.checks,
        'solved_at', k.solved_at)
      from record_books b left join ranked k on k.book_id = b.id
      where b.id = v_book) end)
  into v_result;
  return v_result;
end;
$$;

-- コードの記録帳へ端末のナンプレの記録を合流し、確定した全行を返す（クロスワードの sync_results と同じ形）。
-- 記録帳の作成はクロスワードの create_book が行い、端末はその直後にこれを呼ぶ
create or replace function nanpure_sync(p_code text, p_items jsonb default '[]'::jsonb)
returns jsonb
language plpgsql
security definer set search_path = public
as $$
declare
  v_id uuid := book_for(p_code);
begin
  perform nanpure_import_items(v_id, coalesce(p_items, '[]'::jsonb));
  return jsonb_build_object('book_id', v_id, 'code', normalize_code(p_code), 'solves', nanpure_book_rows(v_id));
end;
$$;

-- ---- 5) 権限: 既定の execute を外し、公開 RPC だけ付け直す ----
revoke execute on function nanpure_givens_ok(text, text) from public, anon, authenticated;
revoke execute on function nanpure_hint_limit() from public, anon, authenticated;
revoke execute on function nanpure_puzzles_guard() from public, anon, authenticated;
revoke execute on function nanpure_score(text, text, text) from public, anon, authenticated;
revoke execute on function nanpure_better(boolean, int, int, int, int, nanpure_solves) from public, anon, authenticated;
revoke execute on function nanpure_import_items(uuid, jsonb) from public, anon, authenticated;
revoke execute on function nanpure_book_rows(uuid) from public, anon, authenticated;

revoke execute on function nanpure_get_puzzle(date) from public;
grant execute on function nanpure_get_puzzle(date) to anon, authenticated;
revoke execute on function nanpure_list_dates() from public;
grant execute on function nanpure_list_dates() to anon, authenticated;
revoke execute on function nanpure_check(date, text, int, text) from public;
grant execute on function nanpure_check(date, text, int, text) to anon, authenticated;
revoke execute on function nanpure_hint(date, text, text) from public;
grant execute on function nanpure_hint(date, text, text) to anon, authenticated;
revoke execute on function nanpure_open(date, text) from public;
grant execute on function nanpure_open(date, text) to anon, authenticated;
revoke execute on function nanpure_ranking(date, text) from public;
grant execute on function nanpure_ranking(date, text) to anon, authenticated;
revoke execute on function nanpure_sync(text, jsonb) from public;
grant execute on function nanpure_sync(text, jsonb) to anon, authenticated;

comment on table nanpure_puzzles is 'ナンプレの問題（1 日 1 問）。解答はクライアントに出さない。公開済みは変更・削除不可';
comment on table nanpure_solves is 'ナンプレの記録帳ごと・日ごとの記録。reveals はヒントを押した回数';
comment on table nanpure_opens is 'ナンプレの、記録帳ごと・日ごとの最初に開いた時刻（ランキングの時計の始まり）';
comment on table nanpure_ranking_entries is 'ナンプレの今日の問題を初めて完答した瞬間の写し。変更不可（削除は可）';
