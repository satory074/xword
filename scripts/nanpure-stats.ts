// ナンプレの段階ごとの集計 SQL を書き出す（読み取りだけ。SQL Editor か MCP で流す）。
//   npm run nanpure:stats > ../xword-private/nanpure/stats.sql
// 見るもの: 段階ごとの完答率・解いた時間（中央値と、対数の平均＝幾何平均）・ヒントを使った割合。
// 記録があるのは引き継ぎコードで連携した人だけ（コードなしの記録はサーバーに残らない）。問題ごとでは数が少ないので段階でまとめる。
// ずれていたら src/lib/nanpure/level.ts の PROFILE を直す（出した日の段階表示は変えない）
const sql = `
select p.level,
       count(*) as records,
       count(*) filter (where s.solved) as solved,
       round(100.0 * count(*) filter (where s.solved) / nullif(count(*), 0), 1) as solved_pct,
       percentile_cont(0.5) within group (order by s.duration_sec) filter (where s.solved) as median_sec,
       round(exp(avg(ln(greatest(s.duration_sec, 1))) filter (where s.solved))::numeric, 0) as geomean_sec,
       round(100.0 * count(*) filter (where s.solved and s.reveals > 0) / nullif(count(*) filter (where s.solved), 0), 1) as hinted_pct
from nanpure_solves s
join nanpure_puzzles p using (puzzle_date)
group by p.level
order by p.level;
`;
await new Promise<void>((done) => process.stdout.write(sql.trim() + "\n", () => done()));
export {};
