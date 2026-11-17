-- 006: ランキング（日ごと・誰でも見られる・名前付き）
--   前提: 005（引き継ぎコード）を適用済み。本番では 007 の名前で当てる（番号が 1 つずれている）。
--
-- 誰が何をできるか（005 の表の最新版。変えるときは scripts/sqltest.ts も直す）:
--   通す  誰でも               get_puzzle / list_puzzle_dates、コードなしの check_grid・reveal_cell（何も記録しない）
--   通す  誰でも               create_book（全体で 1 時間 book_limit_per_hour() 件まで。超えると BUSY）
--   通す  誰でも               get_ranking(日付): 上位 50 件と人数。中身は名前・タイム・ヒント数・答え合わせ数・解いた時刻だけ
--                              （記録帳 id・コード・ハッシュは返さない）
--   通す  コードを持つ人       sync_results / コード付き check_grid・reveal_cell / rotate_code / delete_book
--   通す  コードを持つ人       open_puzzle(今日): その日に最初に開いた時刻を 1 回だけ記録する（今日以外は何もしない）
--   通す  コードを持つ人       set_ranking_name(名前 | null): 自分の記録帳の名前だけを変える・消す
--   通す  コードを持つ人       get_ranking(日付, コード): 上の内容に加えて自分の行
--   通す  コード付き check_grid 今日の問題を初めて完答し、今日開いた記録があればランキングの行を 1 回だけ書く
--   拒否  誤ったコード         BAD_CODE
--   拒否  規則外の名前         BAD_NAME（1〜12 文字。ひらがな・カタカナ・漢字・英数字・ー・々だけ）／ NG 語を含む: NG_NAME
--   拒否  anon・authenticated  record_books / solves / puzzle_opens / ranking_entries / ng_words の直接読み書き
--                              （権限なし＋RLS ポリシーなし。NG 語の一覧は誰にも見せない）
--   拒否  anon・authenticated  内部関数（005 の分に加えて ranking_min_sec / fold_name / normalize_ranking_name /
--                              ng_hit / ranking_entries_guard）
--   管理  オーナー（SQL だけ） record_books.display_name = null（名前を消す）／ ranking_banned = true（掲載停止）
--
-- ランキングに載る条件: 名前がある・掲載停止でない・その日のうちにコード付きで開いてから、コード付きの答え合わせで初めて完答した・
--   開いてから完答までが ranking_min_sec() 秒以上。過去の問題・端末からの取り込み（sync_results / create_book）は載らない。
-- タイムはサーバーが測る（最初に開いた時刻から完答した時刻まで）。一時停止しても止まらない。
-- 並び: ヒントが少ない → 答え合わせが少ない → タイムが短い → 先に解いた（solve_better / betterSolve と同じ順。3 箇所の鏡像）。
-- 防げないこと: 問題は誰でも見られるので、コードなしで先に解いてから打ち込めば短いタイムが作れる。ヒントもコードなしなら数えられない。
--   ランキングは「ゆるい自己申告」と割り切り、荒らしは掲載停止で対処する。

-- ---- 1) 内部関数（表の check 制約が fold_name を使うので先に作る）----

create or replace function ranking_min_sec()
returns int
language sql immutable
set search_path = public
as $$ select 30 $$;

-- NG 語の照合用に表記をそろえる: NFKC（半角カナ→全角、全角英数字→半角）→ 小文字 → ひらがな→カタカナ
--   → 小書き→大書き → 「ー」と空白を除く。名前と NG 語の両方に同じものを掛けて部分一致を見る
create or replace function fold_name(p text)
returns text
language sql immutable
security definer set search_path = public
as $$
  select translate(
    coalesce((
      select string_agg(case when ascii(c) between 12353 and 12438 then chr(ascii(c) + 96) else c end, '' order by i)
      from unnest(string_to_array(lower(normalize(coalesce(p, ''), NFKC)), null)) with ordinality as t(c, i)
    ), ''),
    'ァィゥェォッャュョヮヵヶー ',
    'アイウエオツヤユヨワカケ')
$$;

-- 名前の正規化と検査。空（空白だけを含む）なら null（＝名前を消す）
create or replace function normalize_ranking_name(p text)
returns text
language plpgsql immutable
security definer set search_path = public
as $$
declare
  v text := btrim(normalize(coalesce(p, ''), NFKC));
begin
  if v = '' then
    return null;
  end if;
  if v !~ '^[ぁ-ゖァ-ヺー々0-9A-Za-z一-鿿]{1,12}$' then
    raise exception 'BAD_NAME';
  end if;
  return v;
end;
$$;

-- ---- 2) 表 ----

alter table record_books
  add column display_name text check (display_name is null or char_length(display_name) between 1 and 12),
  add column ranking_banned boolean not null default false;

-- 記録帳ごと・日ごとに「最初に開いた時刻」だけを持つ（ランキングの時計の始まり）
create table puzzle_opens (
  book_id uuid not null references record_books (id) on delete cascade,
  puzzle_date date not null references puzzles (puzzle_date),
  opened_at timestamptz not null default now(),
  primary key (book_id, puzzle_date)
);

-- 完答した瞬間の値の写し。後からヒントや答え合わせを重ねても順位は変わらない（変更はトリガーで拒否。削除は通す）
create table ranking_entries (
  book_id uuid not null references record_books (id) on delete cascade,
  puzzle_date date not null references puzzles (puzzle_date),
  puzzle_version int not null,
  opened_at timestamptz not null,
  solved_at timestamptz not null,
  sec int not null check (sec >= 0),
  reveals int not null,
  checks int not null,
  primary key (book_id, puzzle_date)
);
create index idx_ranking_entries_date on ranking_entries (puzzle_date);

-- NG 語（../xword-private/ng_words.txt から `npm run push -- --ng --sql` で入れる）。fold_name を通した形だけ置ける
create table ng_words (
  word text primary key check (word <> '' and word = fold_name(word))
);

alter table puzzle_opens enable row level security;
alter table ranking_entries enable row level security;
alter table ng_words enable row level security;
-- ポリシーは作らない。読み書きは下の SECURITY DEFINER 関数だけ
revoke all on table puzzle_opens from public, anon, authenticated;
revoke all on table ranking_entries from public, anon, authenticated;
revoke all on table ng_words from public, anon, authenticated;

create or replace function ranking_entries_guard()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  raise exception 'RANKING_ENTRY_IMMUTABLE';
end;
$$;

create trigger ranking_entries_immutable
  before update on ranking_entries
  for each row execute function ranking_entries_guard();

create or replace function ng_hit(p text)
returns boolean
language sql stable
security definer set search_path = public
as $$
  select exists (select 1 from ng_words where strpos(fold_name(p), word) > 0)
$$;

-- ---- 3) 公開 RPC ----

-- 今日の問題を開いた。その記録帳・その日で最初の 1 回だけ時刻を残す。今日以外の日付は何もしない
-- （日付を明示させるので、0 時直前に読み込んだページの呼び出しが翌日の時計を始めることはない）
create or replace function open_puzzle(p_date date, p_code text)
returns jsonb
language plpgsql
security definer set search_path = public
as $$
declare
  v_book uuid := book_for(p_code);
  v_opened boolean := false;
begin
  if p_date = jst_today() and exists (select 1 from puzzles where puzzle_date = p_date) then
    insert into puzzle_opens (book_id, puzzle_date) values (v_book, p_date)
    on conflict (book_id, puzzle_date) do nothing;
    v_opened := true;
  end if;
  return jsonb_build_object(
    'opened', v_opened,
    'named', (select display_name is not null from record_books where id = v_book));
end;
$$;

-- 名前を付ける・変える・消す（p_name が null か空なら消す）。正規化した名前（または null）を返す
create or replace function set_ranking_name(p_code text, p_name text default null)
returns text
language plpgsql
security definer set search_path = public
as $$
declare
  v_book uuid := book_for(p_code);              -- コードの誤りを名前の誤りより先に返す
  v_name text := normalize_ranking_name(p_name);
begin
  if v_name is not null and ng_hit(v_name) then
    raise exception 'NG_NAME';
  end if;
  update record_books set display_name = v_name where id = v_book;
  return v_name;
end;
$$;

-- その日のランキング（p_date が null なら今日）。誰でも呼べる。コードがあれば自分の行（me）も返す
-- me: {name, rank, sec, reveals, checks, solved_at}。載っていなければ rank 以降は null
create or replace function get_ranking(p_date date default null, p_code text default null)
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
    from ranking_entries r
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

-- ---- 4) 答え合わせ: 005 の check_grid に「今日の初めての完答をランキングへ写す」だけを足す（署名・戻り値は同じ）----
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
  v_reveals int;
  v_was_solved boolean;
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
    -- 同じ版ですでに完答していた（取り込み済みの完答も含む）なら、今回はランキングに写さない
    v_was_solved := found and v_existing.puzzle_version = v_p.version and v_existing.solved;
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
    returning checks, reveals into v_checks, v_reveals;

    -- 今日の問題を、この呼び出しで初めて完答し、今日開いた記録があるときだけ 1 回写す
    if v_solved and not v_was_solved and p_date = jst_today() then
      insert into ranking_entries (book_id, puzzle_date, puzzle_version, opened_at, solved_at, sec, reveals, checks)
      select v_book, p_date, v_p.version, o.opened_at, now(),
             greatest(0, floor(extract(epoch from now() - o.opened_at)))::int, v_reveals, v_checks
      from puzzle_opens o
      where o.book_id = v_book and o.puzzle_date = p_date
      on conflict (book_id, puzzle_date) do nothing;
    end if;
  end if;

  return jsonb_build_object('mask', v_mask, 'correct', v_correct, 'total', v_total,
                            'solved', v_solved, 'checks', v_checks);
end;
$$;

-- ---- 5) 権限: 既定の execute を外し、公開 RPC だけ付け直す ----
revoke execute on function ranking_min_sec() from public, anon, authenticated;
revoke execute on function fold_name(text) from public, anon, authenticated;
revoke execute on function normalize_ranking_name(text) from public, anon, authenticated;
revoke execute on function ng_hit(text) from public, anon, authenticated;
revoke execute on function ranking_entries_guard() from public, anon, authenticated;

revoke execute on function open_puzzle(date, text) from public;
grant execute on function open_puzzle(date, text) to anon, authenticated;
revoke execute on function set_ranking_name(text, text) from public;
grant execute on function set_ranking_name(text, text) to anon, authenticated;
revoke execute on function get_ranking(date, text) from public;
grant execute on function get_ranking(date, text) to anon, authenticated;
revoke execute on function check_grid(date, text, int, text) from public;
grant execute on function check_grid(date, text, int, text) to anon, authenticated;

comment on column record_books.display_name is 'ランキングの名前（任意）。null ならランキングに載らない。オーナーは SQL で null に戻せる';
comment on column record_books.ranking_banned is 'true ならランキングに載せない（オーナーが SQL で立てる）';
comment on table puzzle_opens is '記録帳ごと・日ごとの、最初に開いた時刻（ランキングの時計の始まり）';
comment on table ranking_entries is '今日の問題を初めて完答した瞬間の写し。変更不可（削除は可）';
comment on table ng_words is 'ランキング名の NG 語（fold_name 済み）。中身は非公開リポにだけ置く';
