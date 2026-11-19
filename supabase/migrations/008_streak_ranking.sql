-- 008: 連続日数のランキング（ゲームごと・誰でも見られる・名前付き）。表は足さず、日ごとのランキングの写しから数える。
--   前提: 007（ナンプレ）を適用済み。本番では 009_streak_ranking の名前で当てる（番号が 1 つずれている）。
--
-- 誰が何をできるか（追加分。それ以外は 006・007 の冒頭の表のまま。変えるときは scripts/sqltest.ts も直す）:
--   通す  誰でも               streak_ranking(ゲーム): 今続いている連続日数の上位 50 件と人数。
--                              中身は名前・今の連続日数・最長・今日の分が済んだかだけ（記録帳 id・コード・ハッシュは返さない）
--   通す  コードを持つ人       streak_ranking(ゲーム, コード): 上の内容に加えて自分の行（名前が無くても自分の日数は返す）
--   拒否  誤ったコード         BAD_CODE
--   拒否  知らないゲーム       BAD_GAME（'crossword' と 'nanpure' だけ）
--   拒否  anon・authenticated  内部関数 streak_runs（全員の連続日数を記録帳 id 付きで返すので、直接は呼ばせない）
--
-- 数える日: 「その日の日ごとのランキングに載った日」だけ。つまり ranking_entries / nanpure_ranking_entries の行のうち
--   ranking_min_sec() 秒以上のもの（その日のうちにコード付きで開き、コード付きの答え合わせで初めて完答した日）。
--   過去の問題を後から解いた日・端末からの取り込み（sync_results / create_book / nanpure_sync）は数えない。
--   理由: 過去の問題の答えはコードなしのヒントで誰でも全部出せるので、後から埋められる記録で並べると誰でも最長を作れる。
--   そのため端末の連続日数（src/lib/stats.ts。過去の問題を解いても埋まる）とは一致しないことがある。
-- 今の連続: 今日か昨日で終わる連続（今日がまだでも、昨日まで続いていれば数える。stats.ts の起点と同じ）。暦の日で数える。
-- 載る人: 名前がある・掲載停止でない・今の連続が 1 日以上。名前と掲載停止は今の状態で判定する（日ごとのランキングと同じ）。
-- 並び: 今の連続が長い順。同じ日数は同じ順位（rank()）。同順位の中は 最長が長い → 今日の分が済んだ → 名前 の順に並べるだけ。
-- 毎回すべての写しから数える（表を足さないので、名前を消す・掲載停止・1 日分の削除がそのまま効く）。人数が増えて重くなったら考える。

-- ---- 1) 内部関数: 記録帳ごとの今の連続・最長・最後に載った日（名前の有無は見ない）----
create or replace function streak_runs(p_game text)
returns table (book_id uuid, cur int, best int, last_day date)
language sql stable
security definer set search_path = public
as $$
  with days as (
    select r.book_id, r.puzzle_date from ranking_entries r
    where p_game = 'crossword' and r.sec >= ranking_min_sec()
    union all
    select r.book_id, r.puzzle_date from nanpure_ranking_entries r
    where p_game = 'nanpure' and r.sec >= ranking_min_sec()
  ),
  -- 連続する日は「日付 − 記録帳の中での通し番号」が同じ値になる（主キーが (book_id, puzzle_date) なので同じ日は 2 回出ない）
  islands as (
    select d.book_id, d.puzzle_date,
           d.puzzle_date - (row_number() over (partition by d.book_id order by d.puzzle_date))::int as grp
    from days d
  ),
  runs as (
    select i.book_id, count(*)::int as len, max(i.puzzle_date) as last_day
    from islands i
    group by i.book_id, i.grp
  )
  -- 今日か昨日で終わる連続は高々 1 つ（両方あれば 1 つにつながっている）
  select r.book_id,
         coalesce(max(r.len) filter (where r.last_day >= jst_today() - 1), 0)::int,
         max(r.len)::int,
         max(r.last_day)
  from runs r
  group by r.book_id
$$;

-- ---- 2) 公開 RPC ----
-- 返り値: {today, total, rows: [{rank, name, current, best, today_done}], me}
-- me（コードを渡したときだけ）: {name, rank, pos, current, best, today_done}。載っていなければ rank・pos は null。
--   pos は並びの位置（1 始まり。rows の何件目か）。同じ順位が並ぶので、端末は rank ではなく pos で自分の行を見分ける
create or replace function streak_ranking(p_game text, p_code text default null)
returns jsonb
language plpgsql stable
security definer set search_path = public
as $$
declare
  v_today date := jst_today();
  v_book uuid;
  v_result jsonb;
begin
  if p_game is null or p_game not in ('crossword', 'nanpure') then
    raise exception 'BAD_GAME';
  end if;
  v_book := case when p_code is null then null else book_for(p_code) end;
  with runs as (
    select * from streak_runs(p_game)
  ),
  ranked as (
    select s.book_id, b.display_name as name, s.cur, s.best, s.last_day,
           rank() over (order by s.cur desc) as rank,
           row_number() over (order by s.cur desc, s.best desc, s.last_day desc, b.display_name, s.book_id) as pos
    from runs s
    join record_books b on b.id = s.book_id
    where s.cur > 0
      and b.display_name is not null
      and not b.ranking_banned
  )
  select jsonb_build_object(
    'today', to_char(v_today, 'YYYY-MM-DD'),
    'total', (select count(*) from ranked),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'rank', k.rank, 'name', k.name, 'current', k.cur, 'best', k.best, 'today_done', k.last_day = v_today)
        order by k.pos)
      from ranked k where k.pos <= 50), '[]'::jsonb),
    'me', case when v_book is null then null else (
      select jsonb_build_object(
        'name', b.display_name, 'rank', k.rank, 'pos', k.pos,
        'current', coalesce(s.cur, 0), 'best', coalesce(s.best, 0),
        'today_done', coalesce(s.last_day = v_today, false))
      from record_books b
      left join runs s on s.book_id = b.id
      left join ranked k on k.book_id = b.id
      where b.id = v_book) end)
  into v_result;
  return v_result;
end;
$$;

-- ---- 3) 権限: 既定の execute を外し、公開 RPC だけ付け直す ----
revoke execute on function streak_runs(text) from public, anon, authenticated;
revoke execute on function streak_ranking(text, text) from public;
grant execute on function streak_ranking(text, text) to anon, authenticated;

comment on function streak_ranking(text, text) is '連続日数のランキング（日ごとのランキングに載った日だけを数える）。上位 50 件と、コードがあれば自分の行';
