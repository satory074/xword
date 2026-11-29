# CLAUDE.md

Guidance for Claude Code (claude.ai/code) when working in this repository.

# `xword` — 毎日 1 問のカタカナクロスワードとナンプレ

Astro 5, Tailwind v4, TypeScript, GitHub Pages 静的サイト ＋ Supabase（Postgres のみ。**Auth は使わない**）。

```bash
npm run dev / build / typecheck
npm run test        # smoketest（テンプレート・カナ正規化と SQL の一致・語彙バンク lint・埋め・採点・連続日数・ナンプレの生成と段階）+ domtest（jsdom、フェイク Api）+ sqltest（PGlite に migrations を流し、誰が何をできるか・ランキングに載る条件・連続日数の数え方・anon が呼べる関数の許可リストを検査）
npm run gen -- --date YYYY-MM-DD --days N [--force] [--mix 24/48/28] [--new 2] [--review 2]   # 問題生成 → ../xword-private/out/
npm run push        # Supabase へ登録（.env の SUPABASE_SERVICE_ROLE_KEY）。--sql は接続せず SQL を書き出す
npm run push -- --ng --sql > ../xword-private/ng_words.sql   # ランキング名の NG 語を入れ替える SQL（SQL Editor で流す。MCP には流さない）
npm run stress / bankstats                  # stress は新出/復習の実績と 3〜7 日復習の命中率、bankstats はカギの網羅率・難語在庫・頻出語も出す
npm run wiki -- --file animals              # ja.wikipedia の要約・閲覧数を ../xword-private/wiki/ にキャッシュ（カギ執筆の裏取り）
npm run gen:nanpure -- --date YYYY-MM-DD --days N [--force]   # ナンプレ生成 → ../xword-private/nanpure/out/（--sample 200 で段階ごとの分布）
npm run push -- --game nanpure --sql > file.sql   # ナンプレの登録 SQL（未来日だけ。--sql / --dry のみ）
npm run nanpure:stats > file.sql                  # 段階ごとの解答時間・完答率・ヒント率の集計 SQL
```

**アーキテクチャ**: **解答はサーバー側にしかない**。`puzzles` に select ポリシーを作らず、`get_puzzle` RPC が JST 今日以前の spec だけ返す。答え合わせは `check_grid` RPC で採点、ヒントは `reveal_cell`（カーソルのマス 1 文字だけ。語を丸ごと見せると想起が消える）。記録はまず localStorage。**ログインは無く、端末の引き継ぎは「引き継ぎコード」**（`005_transfer_code.sql`。冒頭に「誰が何をできるか」の表）: マイページで `create_book` が記録帳を作ってコードを返し、別端末は `sync_results(code, items)` で合流。連携中は `check_grid`/`reveal_cell` にコードを付けて記録する。**ランキング**は `006_ranking.sql`（冒頭に最新の「誰が何をできるか」）: 名前を付けた記録帳の「今日開いて（`open_puzzle`）、その日のうちにコード付きで初めて完答」した記録を、`check_grid` が `ranking_entries` に写す（タイムはサーバー計測）。`src/lib/`（純 TS、相対 import、DOM/supabase 禁止）→ `src/app/`（DOM 層。`real.ts` が実依存を注入、domtest はフェイク注入）→ `src/pages/` 殻。詳細は README。
**ナンプレ**は `007_nanpure.sql`（冒頭にナンプレの「誰が何をできるか」）: 表・RPC はクロスワードと別（`nanpure_*`）で、`record_books` だけ共有。解答はサーバーだけ（ただし手がかりから誰でも解けるので、守れるのはページから読めないことだけ）。ヒントは押すたびに `nanpure_hint` で盤面の誤りを確かめ、端末の `src/lib/nanpure/hint.ts` が 3 段（技法と場所 → 理由のマス → 決まる数字）を出す。紙の問題（`/nanpure/paper`）はサーバーを呼ばない。
**URL**: `/xword/` は入口（`hub.ts`）、クロスワードは `/xword/crossword/`、ナンプレは `/xword/nanpure/`。旧 `/xword/?d=` は `legacyTarget`（`src/lib/routes.ts`）、旧 `/archive/`・`/ranking/` は `Redirect.astro` がクエリを保って転送。リンクは `src/app/routes.ts` で組む（末尾スラッシュなし＋`?d=`。GitHub Pages がスラッシュを足すときクエリは残る）。

**語彙バンク・生成結果・ランキング名の NG 語（`ng_words.txt`）は `../xword-private/`（非公開リポ）**。公開リポに置くとカギ→答えが grep できる。`out/*.json` は解答入りで、削除しない（語のクールダウン履歴）。ナンプレの生成結果は `../xword-private/nanpure/out/`（`out/` に混ぜると history・preview・push・bankstats がクロスワードとして読んで壊れる）。

**Gotcha**:
- カナの変換表（小書き→大書き、長音の揺れ）は `src/lib/kana.ts` と `002_rpc.sql` の `translate()` の**二重管理**。smoketest 2 が文字単位で突き合わせる。変更は両方同時に
- `scoreCells`（grid.ts）と `score_cells`（SQL）、`betterSolve`（storage.ts）と `solve_better`（SQL）も鏡像。順序を変えるときは両方。ランキングの並び（006 `get_ranking` の `order by reveals, checks, sec, solved_at`）は 3 つ目の写し
- 盤面・解答は 49 文字の行優先文字列（`#` 黒 / `_` 空欄 / カナ）。テンプレートは `data/templates/7x7.json` に変種（転置・反転）も明示的に列挙し、読み込み時に `validateTemplate` で再検証する。反転で語頭マスの位置が変わると実語彙で埋まらない変種があるので自動生成しない
- 公開済み問題の solution/answers は DB トリガーで変更不可。`push` は今日以前を `--force` なしで拒否、`solves` がある日は `--force` でも拒否
- 二重解 lint は warning のみ（片方向にしか属さないマスがある語は構造的に別候補が必ずある）。preview.html で目視する
- カギの読み漏れ検査（ひらがな）は 3 文字以上だけ。2 文字は「めでたい」の「たい」のような偽陽性が多い
- 語彙バンクの `kana` は正規化済みで書く（ッ→ツ、ャ→ヤ、ヴ・ヲ不可、2〜5 文字、ン・ー 先頭禁止）。lint が `npm test` と `bankstats` で走る
- **カギは 3 配列** `clues`（lv1 直接）/ `clues2`（ひとひねり）/ `clues3`（ひねり）。書き方と例は `../xword-private/CLUES.md`。difficulty ≥ 2 の語に `clues3` は書かない（生成器が使わない）。2 文字語の `clues3` は lint エラー。未知のキー（`clue2` 等の typo）は読み込みで例外
- **難易度の調整は `scripts/gen/level.ts` の `DEFAULT_PROFILE` だけ**。公平性ルール（lv3 は完全交差の語のみ・実効難易度 3 同士は交差しない・二重解注意の語は lv1・**新出語は完全交差のみ・新出同士は交差しない・新出は lv1**）は `lintFill` / `lintLevels` が最後の砦。配分未達は warning で埋めは捨てない（新出 0 の候補だけは保留して他を少し試す）
- **語彙が増える出題（algo 3）**: difficulty ≥ 2 の語は「新出」（履歴に無い語）と「復習」（過去に出た語）に分かれ、判定は `history.ts` の `schedule()` が単一の情報源（`recency` 未登録 = 新出、`review` に載る = 復習）。クールダウンは difficulty 別: d1 は 10 日、難語は `HARD_SCHEDULE`（1 回目 3〜7 日後がウィンドウ、2 回目 14〜30 日、3 回目以降 45 日空ける）。`out/*.json` の `learn` に新出/復習のスロット id。研究上の根拠は README「語彙が増える出題」
- `gen --force` で作り直すとき、開始日以降の旧 `out/*.json` は履歴に数えない（数えると直近の語が全部クールダウンに入る）。`schedule()` も未来日は数えない。`ALGO_VERSION` を上げると同じ日付でも別の問題になる（現在 3）
- **入力は隠し `<input>` が受ける**（`puzzle.ts`）。`value` が唯一の真実で、`consumeHidden` は読んだら必ず空にする（`input`／`compositionend` の発火順がブラウザで違っても欠けず重複しない）。変換中の判定は **InputEvent の** `isComposing`（要素には無い）＋ `composing` フラグ。隠し input は `.xw-grid` の**兄弟**に置く（`renderGrid` が innerHTML を差し替えるので子に入れると消える）。`pointerdown` の `preventDefault` でフォーカスを守る。矢印は盤面を 2D に動き（`moveFree`）、語の外に出ると `selected=false`（語の色なし・点線枠）。Enter は未選択なら選ぶ、選択中なら縦横切替（`onKey toggleDir` が両方を担う）。IME 確定の Enter は `isComposing`・229・`compositionend` 後 100ms（`composedAt`）で捨てる。答え合わせは Ctrl/⌘+Enter のみ
- **入力モード**は `xword:kb`（`device`＝端末のキーボード（既定）/ `screen`＝50 音パネル）。`inputmode` の切替はクリック内で blur→focus しないと iOS が反映しない。ローマ字は `src/lib/romaji.ts`（バッファの `"N"` は nn の 2 つ目）。゛゜は `lastTyped`（直前に書いたマス）に掛ける
- **画面の配置**（README「画面の配置」）: カギ欄は盤面の**上**（OS キーボードが下を覆ってもカギが見える）。マスの大きさは `.play` をコンテナにした `100cqi` と `fitBoard` が書く `--cell-h`（フォーカス中・非ズームなら `visualViewport.height`）の小さい方。`.board` 自身はコンテナにしない（auto の列で幅 0 になる）。隠し input の位置は CSS が `--r`/`--c` から計算する（px を直書きしない）。49 マスは `buildGrid` で 1 回だけ作り、`renderGrid` は差分だけ（黒マスに `data-cell` を付けない。domtest が数える）
- 隠し input は `tabindex="-1"`。Esc で盤面から出る（Tab は語の移動に取られるため）。操作列は端末モードでも DOM に残す（domtest ⑤ が ゛ と入力方法の切替を押す。PC では CSS で隠す）
- 答え合わせの結果は状態行（`statusMsg`。盤面へ書くと null に戻る）。トーストだけに出る情報を作らない。通知は `ui.ts` の `notify`（見た目）/ `announce`（読み上げ。#xw-live）。「入力を消す」・マイページの作り直し／連携解除／削除は確認ダイアログを通す（domtest ⑤⑧）
- `<dialog>`・popover は jsdom 29 に無い。`openDialog`/`closeDialog`/`togglePopover`（ui.ts）が属性の切り替えで代用する。Tailwind の初期化が `margin: 0` にするので `.dialog` に `margin: auto` が要る
- 配色はトークン経由だけ（直書きするとダークで反転しない）。ダークは白マスを灰にして黒マスと 3:1。値を変えたらコントラストを測り直す
- **見た目は「問題集に書き込む」**（README「画面の配置」）: 活字（問題・手がかり・ヒントで開いた文字）と手書き（自分で入れたカナと数字。`--font-hand` = Klee One）を書体で分ける。蛍光ペン（`--marker`/`--word-bg`/`--cursor`）は今いる場所、赤ペン（`--pen-red`）は採点。**花丸は完答の印にだけ使う**（domtest ⑱・①）。手書きの書体はカタカナと数字の分割ファイル 3 つだけを `unicode-range` で読むので、ほかの文字に `--font-hand` を当てても活字のまま
- **ヒントは 1 マス 1 文字**（`reveal_cell`）。`solves.reveals` は 003 以降「文字数」（002 までの行は語数）。旧 `reveal_slot` はキャッシュされた旧クライアント用に残し、`004_drop_reveal_slot.sql` で削除する
- Supabase 無料枠は 1 週間無アクセスで停止 → `.github/workflows/keepalive.yml` が毎日 RPC を叩く
- **同じ Supabase プロジェクトに `hiiki-ateru`（12球団当て）の集計が同居する**: スキーマ `hiiki`（API に出さない）と、public の関数 `hiiki_record_result`（anon 可）・`hiiki_export_counts`（service_role だけ）。定義は `../hiiki-ateru/supabase/migrations/001_hiiki.sql`。2026-11-25 に MCP で適用したので、**本番のマイグレーション履歴に `hiiki_001_counts` が並ぶ**（xword の `supabase/migrations/` には無い。消さない）。xword の sqltest ⑭ の許可リストは xword のマイグレーションだけを見るので影響しないが、本番の anon が呼べる関数はこの 1 つ分増える。keepalive はこの workflow が兼ねる
- **引き継ぎコードは鍵**（16 文字 Crockford base32 = 80 bit）。DB には `sha256` だけを置き、平文を保存する列を作らない。生成も正規化（O→0、I/L→1、区切り除去）も**サーバーだけ**で行い、TS 側に鏡像を作らない（`sync_results` が正規化済みのコードを返し、端末はそれを `xword:link:v1` に保存）。共有テキストやログにコードを混ぜない
- `BAD_CODE`（別端末で作り直し・削除）を受けたら連携だけ外す。**端末の記録は消さない**。答え合わせ・ヒントはコードなしで 1 回やり直す（`serverlink.ts` の `withLink`。クロスワードとナンプレで共通）
- 表・RPC を足したら `scripts/sqltest.ts` の不変条件も直す。Supabase は public の表・関数に anon/authenticated の全権限を既定で付けるので、内部関数は `revoke execute`、表は `revoke all` を必ず書く（sqltest のスタブも同じ既定権限にしてある）。**sqltest ⑭ は anon / authenticated が実行できる関数を公開 RPC の許可リスト（`PUBLIC_RPC`）と完全一致で比べ、public の表に権限が 1 つでもあれば落ちる**。公開 RPC を足したら許可リストにも足す。`puzzles` だけ表の権限が残っていたのを 007 で剥がした（RLS で既に全拒否だった）
- Supabase Auth の新規登録はダッシュボードで止める（既定ではメール登録が開いている）。`/auth/v1/settings` の `disable_signup:true` で確認
- **ランキング**（006）:
  - `ranking_entries` は完答した瞬間の写しで**書いたら変えない**（トリガー。直すなら delete）。名前の変更・削除・掲載停止（`record_books.display_name` / `ranking_banned`）は全部の日に効く
  - 時計は「今日の問題をコード付きで最初に開いた時刻」から。**一時停止しても止まらない**（盤面ページの注記「ランキングの時計は止まりません」を消さない）。`open_puzzle` は日付を明示して渡し、今日以外はサーバーが黙って無視する
  - 名前の検査（文字種・1〜12 文字・NG 語）は **SQL だけ**（`normalize_ranking_name` / `ng_hit` / `fold_name`）。TS に鏡像を作らない。マイページは入力をそのまま送り、返ってきた正規化済みの名前を出す
  - NG 語の本物の一覧は非公開リポだけ。sqltest はテスト用の語を自分で入れる（CI に private は無い）
  - 防げない: コードなしで先に解いてから打ち込む・ヒント数を `sync_results` で下げる。「ゆるい自己申告」として README の運用 SQL で外す
- **連続日数のランキング**（`008_streak_ranking.sql`。本番名は 009）: 数えるのは**日ごとのランキングに載った日だけ**（`ranking_entries` / `nanpure_ranking_entries` の 30 秒以上）。取り込み・後から解いた過去の問題を数えると、コードなしのヒントで誰でも最長を作れる。端末の `stats.ts` の連続日数とは別物で、一致させようとしない。表は足さず毎回写しから数える（`streak_runs` は記録帳 id 付きなので anon に出さない）。同じ日数は同じ順位なので、自分の行は rank でなく `me.pos` で見分ける。ページは `crossword/streak`・`nanpure/streak`（`streak.ts`）、日ごととはタブ（`rankTabs`）で行き来する
- RPC のエラーは `api.ts` が `ApiError`（日本語 message ＋ 元の key）にして投げる。分岐は `errorKey(e)` で key を見る（message は日本語化済みなので文字列一致では判定できない）
- **ナンプレ**:
  - 盤面は 81 文字の行優先（`0` が空欄）。採点の mask は `g` 手がかり / `1` / `0` / `_`。`scoreNanpure`（`src/lib/nanpure/score.ts`）と SQL `nanpure_score` は鏡像（sqltest ㉑ がランダムな盤面で突き合わせる）。ランキングの並びは `nanpure_ranking` で 4 か所目の写し
  - **難易度の調整点は `src/lib/nanpure/level.ts` だけ**（曜日 → 段階、`PROFILE`）。段階の判定もヒントも `logic.ts` の同じ技法表を使う（技法を足すなら段階・ヒントの文言 `hint.ts`・遊び方 `LEVEL_TECHS` を一緒に）。`ALGO_VERSION`（`scripts/nanpure/generate.ts`）を上げると同じ日付でも別の問題になる
  - 公開済みの問題は手がかり・段階・解答・日付を変えられない（`nanpure_puzzles_guard`）。`push --game nanpure` は今日以前を `--force` でも拒否する
  - 端末の結果はゲームごとのキー（`RESULTS_KEY` / `NANPURE_RESULTS_KEY`）。`readResults`・`applyServerRows` などはキーを省くとクロスワード。ナンプレで省くと同じ日付のクロスワードの記録を上書きする（domtest ⑰）
  - 同期はゲームごと（`sync.ts`。ページが出すゲームだけ。入口とマイページは両方）。ナンプレの同期が BAD_CODE 以外で失敗しても連携は保ち、未同期のまま次に送り直す
  - 盤面部品 `src/app/nanpure/play.ts` は毎日と紙で共通。`render()` を呼び直しても root のイベントは 1 回だけ付ける（`bound`）。ヒントの 2 段目のシングルは答えのマスを言わず理由（置かれた数字と入らない空きマス）を光らせる。光らせるマス・枠・カーソルは色だけでなく線でも示す（地の色だけでは 3:1 に届かない）
  - CSS: `.play-main` にはクロスワードの 2 カラム指定が効くので、ナンプレは `.play-main.np-main` で打ち消している
