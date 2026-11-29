# xword

毎日 1 問ずつ、7×7 のカタカナクロスワードと 9×9 のナンプレ（紙の問題を入れて解くモードも）。ログインは無い。記録（完答日数・連続日数）は端末に残り、マイページで「引き継ぎコード」を発行すると端末をまたいで残せる（メールアドレスは預からない。名前はランキングに参加する人だけが任意で付ける）。

- 本番: https://satory074.github.io/xword/
- スタック: Astro 5 + Tailwind v4 + TypeScript（GitHub Pages 静的ホスティング）＋ Supabase（Postgres のみ。Auth は使わない）
- 問題は `../xword-private/`（**非公開リポ**）でローカルに生成し、Supabase に登録する（クロスワードは語彙バンクから、ナンプレは乱数から）
- URL: `/xword/` 入口（今日の 2 問）／`/xword/crossword/`（+`archive`・`ranking`）／`/xword/nanpure/`（+`archive`・`ranking`・`paper`）／`/xword/mypage/`（共通）。
  2026-11 に入口を作ったとき、クロスワードを `/` から `/crossword/` へ移した。旧 `/xword/?d=…` は入口が（`src/lib/routes.ts` の `legacyTarget`）、
  旧 `/archive/`・`/ranking/` は転送だけのページ（`src/layouts/Redirect.astro`。Astro の `redirects` はクエリを落とすので使わない）がクエリを保って転送する

## コマンド

```bash
npm install
npm run dev        # http://localhost:4321/xword/（.env に PUBLIC_SUPABASE_URL / ANON_KEY）
npm run build      # dist/ に静的ファイル生成
npm run typecheck  # astro check
npm run test       # smoketest（純ロジック・テンプレート・語彙バンク lint）+ domtest（jsdom、フェイク Api 注入）+ sqltest（PGlite に migrations を流して権限を検査）

npm run bankstats                         # 語彙バンクの統計（長さ別・薄い文字・カギのレベル網羅率）
npm run wiki -- --file animals            # 表記を ja.wikipedia で引いて要約と閲覧数を ../xword-private/wiki/ にキャッシュ（カギ執筆の裏取り用）
npm run stress -- --days 60               # 60 日連続生成の成功率・再利用間隔・カギ配分・新出/復習の実績・難語在庫を計測（ファイルは書かない）
npm run gen -- --date 2026-11-02 --days 30   # 問題生成 → ../xword-private/out/<date>.json + preview.html
npm run gen -- --date 2026-11-02 --days 30 --force --mix 24/48/28 --new 2 --review 2   # 作り直し（開始日以降の旧ファイルは履歴に数えない）。--mix/--new/--review で配分の実験
npm run push -- --dry                     # 登録内容の確認
npm run push                              # 未来日の問題を Supabase に登録（.env の SERVICE_ROLE_KEY）

npm run gen:nanpure -- --date 2026-11-23 --days 30   # ナンプレ生成 → ../xword-private/nanpure/out/<date>.json + preview.html（段階は曜日で決まる）
npm run gen:nanpure -- --sample 200                  # 段階ごとの候補の分布（src/lib/nanpure/level.ts の範囲を決め直すとき）
npm run push -- --game nanpure --sql > out.sql       # ナンプレの登録 SQL（未来日だけ。必ずファイルへ）。--dry で一覧
npm run nanpure:stats > stats.sql                    # 段階ごとの解答時間・完答率・ヒント率を出す集計 SQL（読み取りだけ）
```

## アーキテクチャ

**解答はサーバーにしかない。** 問題（盤面・カギ）も `get_puzzle` RPC が JST 今日以前だけ返す。答え合わせは `check_grid` RPC がサーバー側で採点し、ヒントは `reveal_cell` RPC がカーソルのマス **1 文字だけ**返す（語を丸ごと見せると想起が消えて定着しない）。結果はまず localStorage に残る。

**記録の引き継ぎはログインではなく「引き継ぎコード」**（`005_transfer_code.sql`）。個人情報を預からないため、Google ログインは採らなかった（2026-11-14）。
- マイページで発行すると `create_book` が「記録帳」（ランダム id）を作り、端末の記録をサーバーで再採点して取り込み、コード（Crockford base32 の 16 文字 = 80 bit）を 1 度だけ返す。別端末ではコードを入れると `sync_results` が記録を合流させる。以後はコード付きの `check_grid` / `reveal_cell` がその記録帳に書く
- DB に置くのは `sha256(コード)` だけ。コードの生成も正規化（O→0 など）もサーバーだけが行う。80 bit の乱数なので総当たりは現実的でなく、試行回数制限は置かない。記録帳の作成だけは全体で 1 時間 60 件まで（`BUSY`）
- コードは記録帳を読み書きできる鍵。作り直し（`rotate_code`）で古いコードは `BAD_CODE` になる。`BAD_CODE` を受けた端末は連携だけ外し、端末の記録は消さない
- Supabase Auth の新規登録はダッシュボードで止めてある（下の「セットアップ」）。テーブルは anon / authenticated から一切触れず、読み書きは SECURITY DEFINER の RPC だけ

**ランキング**（`006_ranking.sql`。冒頭に最新の「誰が何をできるか」の表）。日ごとの表を誰でも見られる（`ranking` ページ）。
- 載るのは、マイページで**名前を付けた**記録帳が、**その日のうちに**コード付きで今日の問題を開き、コード付きの `check_grid` で**初めて**完答した記録だけ。過去の問題・端末からの取り込み（`sync_results` / `create_book`）・30 秒未満（`ranking_min_sec()`）は載らない
- **タイムはサーバーが測る**: 連携中の端末が今日の問題を開くと `open_puzzle` が「最初に開いた時刻」を 1 回だけ残し（`puzzle_opens`）、完答した瞬間に `check_grid` がその差と、その時点のヒント数・答え合わせ数を `ranking_entries` に写す（以後変わらない。トリガーで変更を拒否）。一時停止しても止まらない。朝に開いて夜に解くと半日がタイムになる（承知の上の仕様）
- 並び: ヒントが少ない → 答え合わせが少ない → タイムが短い → 先に解いた（`solve_better` / `betterSolve` と同じ順の 3 つ目の写し）。上位 50 件＋自分の行（`get_ranking` は記録帳 id・コード・ハッシュを返さない）
- 名前は自由入力（1〜12 文字、ひらがな・カタカナ・漢字・英数字・ー・々）。検査はサーバーだけ（`normalize_ranking_name`）。NG 語は `fold_name`（NFKC・ひらがな→カタカナ・小書き→大書き・ー除去）でそろえて部分一致（`ng_hit`）。一覧は `../xword-private/ng_words.txt` にだけ置く。同じ名前は許す。名前を変える・消すと全部の日に効く
- **防げないこと**: 問題は誰でも見られるので、コードなし（シークレットウィンドウ等）で先に解いてから打ち込めば短いタイムが作れる。コードなしのヒントは数えられず、今日の未完答の行のヒント数は `sync_results` で下げられる。ランキングは「ゆるい自己申告」と割り切り、荒らしは下の「運用」の SQL で外す

**連続日数のランキング**（`008_streak_ranking.sql`。冒頭に追加分の「誰が何をできるか」）。ゲームごと、いつも今日の時点（`streak` ページ。日ごとのランキングとはページ上のタブで行き来する）。
- **数えるのは「日ごとのランキングに載った日」だけ**（`ranking_entries` / `nanpure_ranking_entries` の 30 秒以上の行）。過去の問題を後から解いた日・端末からの取り込みは数えない。過去の問題の答えはコードなしのヒントで誰でも出せるので、後から埋められる記録で並べると誰でも最長を作れるため。だからマイページの連続日数（端末の記録から数える。過去の問題を解けば埋まる）とは一致しないことがある（ページに注記あり）
- 今の連続は「今日か昨日で終わる連続」（今日がまだでも昨日まで続いていれば数える。`stats.ts` と同じ起点）。暦の日で数える。ヒントを使っても途切れない
- 並び: 今の連続が長い順。同じ日数は同じ順位（`rank()`）。上位 50 件＋自分の行。同順位が並ぶので、自分の行は `me.pos`（並びの位置）で見分ける（rank では取り違える）
- 表は足さず、毎回写しから数える。名前を消す・掲載停止・1 日分の削除（下の「運用」の SQL）がそのまま連続にも効く

```
src/lib/    純 TS（DOM・supabase 依存なし）: kana（正規化）/ romaji（ローマ字→カナ）/ grid（盤面・採点）/ bank（語彙索引）/ rng / date（JST）
            storage（端末保存・記録の優劣。結果のキーはゲームごと）/ stats（連続日数）/ share / errors / routes（古い URL の転送先）/ types（Api I/F = 境界）
            nanpure/{board,solve,logic,hint,score,level,storage}（ナンプレ。下の「ナンプレ」）
src/app/    DOM 層: supabase / api（Api 実装）/ real（エントリ）/ ui（通知・確認ダイアログ・dialog/popover の代替）/ routes（ゲームごとのリンク）
            hub（入口）/ puzzle（クロスワードの盤面・入力・答え合わせ）/ keyboard（50 音パネル・入力モード）/ nanpure/{play,daily,paper}
            / sync（引き継ぎコードの発行・入力・ゲームごとの同期）/ serverlink（コード付きの呼び出し）/ rankpanel（完成パネルの順位）
            / games（過去の問題・ランキングのゲームごとの違い）/ archive / ranking（日ごと）/ streak（連続日数）/ mypage
src/pages/  index（入口）/ crossword/{index,archive,ranking,streak} / nanpure/{index,archive,ranking,streak,paper} / mypage / archive・ranking（旧 URL の転送）
scripts/    gen.ts（生成 CLI）/ gen/{fill,lint,level,history,generate,preview,bankio}.ts / push.ts / stress.ts / bankstats.ts / wiki.ts
            gen-nanpure.ts / nanpure/{generate,io,preview}.ts / nanpure-stats.ts
            smoketest.ts / domtest.ts / sqltest.ts（「誰が何をできるか」・ランキングの条件・anon が呼べる関数の許可リストを PGlite で検査）
data/templates/7x7.json   黒マステンプレート（7 種とその転置・反転のうち、実語彙で埋まることを確認した変種のみ）
supabase/migrations/      001_schema.sql（テーブル・RLS・不変トリガー）/ 002_rpc.sql（RPC・権限）/ 003_reveal_cell.sql（1 文字ヒント）/ 004_drop_reveal_slot.sql
                          / 005_transfer_code.sql（ログイン廃止・引き継ぎコード）/ 006_ranking.sql（ランキング。クロスワードの誰が何をできるかの最新の表は冒頭）
                          / 007_nanpure.sql（ナンプレ。ナンプレの誰が何をできるかは冒頭）/ 008_streak_ranking.sql（連続日数のランキング）
../xword-private/         words/*.json（語彙バンク）・out/（クロスワードの生成結果、解答入り。難語の間隔反復の履歴でもある）
                          ・nanpure/out/（ナンプレの生成結果、解答入り）・ng_words.txt（ランキング名の NG 語）← 公開しない
```

## ナンプレ

9×9、1 日 1 問・全員共通。名前は「ナンプレ」（「数独」はニコリの登録商標なので、タイトル・説明・共有文・パスのどこにも使わない）。

**解答はサーバーにだけ置く**（クロスワードと同じ形。`007_nanpure.sql`。冒頭に「誰が何をできるか」）。ただし答えが 1 つの問題なので、手がかりがあればどんな解答ソフトでも答えが出る。サーバーに置くのは「ページから読めなくする」ためだけで、ランキングはクロスワードと同じく「ゆるい自己申告」。ルール違反（同じ行・列・ブロックに同じ数字）は手がかりと入力だけで分かるので、端末が即時に表示する（答えとは比べない）。

- 表と RPC はクロスワードと別（`nanpure_*`）。記録帳 `record_books`（コード・名前・掲載停止）だけ共有するので、引き継ぎコード 1 つで両方の記録が移り、名前と掲載停止は両方のランキングに効く。記録帳の作成はクロスワードの `create_book`、端末はその直後に `nanpure_sync` でナンプレの記録を預ける
- 公開済み（JST 今日以前）の問題は手がかり・段階・解答・日付のどれも変えられず、消せない（トリガー）。変えられないので版（version）は持たない
- 答え合わせ（`nanpure_check`）は押したときだけ（全部埋めても自動では判定しない。クロスワードと同じ）。誤りマスに印が付く
- **ヒントは「次に使える技法を指す」3 段**（`src/lib/nanpure/hint.ts`）。押すたびに `nanpure_hint` が盤面の誤りを確かめ、誤りがあれば印を付けるだけ（1 回と数える）。無ければ端末が「次に数字が決まる 1 マス」までの手順を計算し、1 段目 技法の名前と場所 → 2 段目 理由のマス（シングルは置かれている数字と入らない空きマス。答えのマスはまだ言わない）→ 3 段目 決まるマスに数字を入れる。候補は利用者のメモではなく置かれた数字から計算する（メモで正解の候補を消していても的外れにならない）。押した回数がヒント数
- ランキングはクロスワードと同じ条件・並び・最短 30 秒。連続日数・記録はゲームごと（端末キー `xword:nanpure:results:v1`）。ヒントを使っても連続日数は途切れない
- 入力は「マスを選んでから数字」。数字パッドを常に出し、スマホで OS のキーボードは出さない（マスは input ではなく `role="grid"` の gridcell、roving tabindex）。メモ（3×3 の定位置）と、数字を入れたら同じ行・列・ブロックのメモから消す、元に戻す／やり直す、同じ数字と行・列・ブロックの強調、残り個数。候補の自動記入は入れない（易しい日をただの作業にし、ランキングの公平さも崩す）
- **紙の問題**（`/nanpure/paper`）: 新聞や本の問題を入れて、同じ補助機能で解く。答え合わせ・ヒントは無く、「完成を確かめる」は全部埋まってルール違反が無いかだけを見る。端末に 1 問だけ保存し、サーバーは呼ばない（他社の問題を再配布しないよう、共有もしない）
- リーグ・レーティング（成績で難易度を変える）は入れなかった（2026-11-18）。毎日の問題を人ごとに変える前例が無い（Chess.com・Lichess・NYT は全員共通の毎日＋別の練習モード）、Glicko-2 は 1 期 10〜15 局・Elo で問題の難しさを推定するには 1 問 100 人以上が目安、ログインが無いので新しいコードでレーティングを初期化できる、わざと負けて易しいリーグへ下がれる、クロスワードの復習の予定が全員共通の問題を前提にしている。利用者が増えたら「ナンプレのレート戦（何問でも解ける練習。本人が易しめ・ふつう・難しめを選ぶ）」を別に考える

### ナンプレの難易度（`src/lib/nanpure/level.ts` が唯一の調整点）

段階は曜日で決める: 月火 **初級**（シングルだけ）、水木 **中級**（＋ポインティング・クレーミング）、金土 **上級**（＋ネイキッド/ヒドゥンのペア・トリプル）、日 **難問**（＋X-Wing・XY-Wing・スカイスクレイパー・2-String Kite を 1〜2 回）。連鎖・仮定（背理法）・当てずっぽうはどの段階でも使わない。

- 段階は「解くのに要る一番難しい技法」で決める（`logic.ts` が易しい技法から 1 手ずつ試す。生成とヒントで同じものを使う）。手がかりの数では決めない
- 生成のふるい（`scripts/nanpure/generate.ts`）: ①答えが 1 つで理屈だけで解ける ②その段階の技法が要る（1 つ下の段階までの技法では解けない）③序盤 25 手の「シングルで決まるマスの数」の平均が段階の下限以上、初級・中級は最初からシングルが 3 か所以上 ④消すだけの手の数と、その段階の技法の回数に上限 ⑤手がかりは点対称（180°）
- 根拠: 実際の解答時間との相関は、手がかりの数 r≈0.25、総当たりの手間 0.16–0.25 に対し、最難技法 0.70–0.86、各局面で打てる手の数 0.67–0.69、組み合わせ 0.84–0.95（Pelánek 2014, arXiv 1403.7373）。避けるもの: 手がかりの数で決める・当てずっぽうが要る・最難技法だけで決める・長いだけ・上の段階に易しい問題が混ざる（ランダムに作ると半分近くはシングルだけで解ける）。曜日で傾斜を付けるのは GM Puzzles・NYT の定番で、易しいほど長く遊ばれる（TU Delft の実験）ので一番上も週 1 回の軽い難問に抑えた
- 範囲は 2026-11-18 に段階ごと 200 個の候補の分布を見て決めた（値と分布は `level.ts` のコメント）。公開後は `npm run nanpure:stats` の集計で段階ごとの解答時間を見て直す（出した日の段階表示は変えない）。1 問あたりの解答数が少ないので、問題ごとではなく段階ごとに見る

### 入力（PC のキーボード・スマホの OS キーボード・50 音パネル）

盤面の文字は **端末のキーボードで打つ**のが既定（`puzzle.ts` の隠し `<input>` が受ける）。PC は日本語 IME でも IME オフのローマ字でもよく、スマホはマスをタップすると OS のキーボードが出る。操作列の「50音パネル」か ⋯ メニューで画面内の 50 音キーボードに切り替えられる（端末ごとに `xword:kb` に保存。50 音パネル中は `inputmode="none"` で OS キーボードを出さない）。

- IME で語をまとめて確定すると、カーソルから語に沿って順に入る。変換中の文字はマスに薄く仮表示され、盤面には書かれない。語の末尾で打ち切る（余りは捨てる）。ヒントで開いたマスは 1 文字消費して通過する。
- 隠し input の `value` が唯一の真実で、読んだら必ず空にする。`input` と `compositionend` の発火順はブラウザで違う（Chrome: input→compositionend、Firefox/Safari: 逆）が、後から来た方は空を読んで何もしないので、欠けも重複も起きない。
- **矢印キーは盤面を上下左右に動く**（黒マスは飛ばす）。選ばれている語の中を動く間は選択のまま、語の外に出ると黄色いマスに点線の枠が付いて「未選択」になる。**Enter 1 回目でそのマスの語を選び、2 回目以降は押すたびに縦横を切り替える**（マスを 2 回クリックしたのと同じ）。Space と画面の「ヨコ/タテ」も同じ動き。未選択のまま文字を打つと、そのマスの語を選んで書く。
- IME 確定の Enter は無視する（`isComposing`・keyCode 229・`compositionend` の直後 100ms。Safari は確定の Enter を `compositionend` の後に `isComposing=false` で届けることがある）。未確定のローマ字がある Enter はその確定だけ。答え合わせはボタンか **Ctrl/⌘+Enter**。
- IME オフのローマ字は `src/lib/romaji.ts` で変換（Google IME 準拠。ヘボン・訓令の両方、`nn`・`n'`・n+子音 → ン、`kk` → ツ）。未確定の綴りはカーソルのマスに薄く表示し、Backspace で 1 字戻る。語末の `n` はカーソル移動・タップ・Enter で ン に確定。
- キー: Backspace / Delete 削除、Tab / Shift+Tab で次・前のカギ。画面の ◀ ▶ は語の中を前後に動く。
- 50 音パネルの ゛゜は **直前に打った文字**に付く（打った直後はカーソルが次のマスに進んでいるため）。
- マス・キー・カギ・ボタンの `pointerdown` を `preventDefault` して隠し input からフォーカスを奪わない（スマホでタップのたびに OS キーボードが閉じるのを防ぐ）。隠し input はカーソルのマスに重ねてあり（CSS が `--r`/`--c` × `--cell` で置く）、PC の IME 候補窓がマスの横に出る。
- 隠し input は `tabindex="-1"`（Tab は語の移動に使うので、Tab 順に入れると出られない）。**Esc で盤面から出て**カギ欄のボタンへ移り、そこから Tab でボタン・カギ一覧・メニューへ行ける。盤面へはカギ欄・カギ一覧のボタン（Enter）かマスのクリックで戻る。

### 画面の配置（`puzzle.ts`・`globals.css`）

- **カギ欄（‹ 本文 ›）は盤面の上**。スマホで OS キーボードが開いて画面の下側を覆っても、今のカギと盤面は見える。本文を押すと縦横の切り替え、‹ › で前後のカギ。
- マスの大きさ `--cell` は「幅（`.play` をコンテナにした `100cqi`）」と「見えている高さ（`--cell-h`）」の小さい方（28〜60px）。`--cell-h` は `fitBoard` が書く: 隠し input にフォーカスがありピンチズームしていない間は `visualViewport.height`、それ以外は `innerHeight` から、カギ欄と操作列（50 音モードではボタン列も）を引いて 7 で割る。OS キーボードが開いたら（visualViewport が 120px 以上縮んだら）少し待って盤面を上端に寄せる（iOS は自分でもスクロールするので、その後に）。
- 端末キーボードモードでも、スマホでは操作列（◀ ヨコ/タテ ▶ ⌫）を出す（Android の Gboard は空の input の Backspace を届けないことがある）。PC（`pointer: fine`）では CSS で隠すだけで DOM には残す。
- PC（`.play` が 48rem 以上）は盤面とカギ一覧の 2 カラム。一覧は自分でスクロールし、選択中の行は一覧の中だけ動かして見せる（ページは動かさない）。交差するカギも淡く示す。
- 答え合わせの結果・ヒントの知らせは盤面下の**状態行**に出し、次に書き込むまで残す（トーストだけに出る情報を作らない）。全部埋まったら「答え合わせ」を強調するが、自動では判定しない。
- ⋯ メニュー（`popover`。無い環境は `hidden` で代用）: 入力方法・タイマーを隠す（`xword:timer`）・遊び方・入力を消す（確認ダイアログを通す）。タイマーを押すと一時停止（盤面とカギを `inert` にして隠し、書き込みも止める）。
- 初めての端末だけ盤面の上に案内カードを出す（`xword:intro`。開いた瞬間のモーダルは出さない）。
- 完成したら操作の場所を結果パネルに置き換え、見出しへフォーカス。次の問題（JST 0 時）までの残り時間と共有（スマホは共有シート、PC はコピー、失敗したら選択できる欄）。
- 見た目の決まりは「問題集に書き込む」（2026-11-29 に、生成り×朱から作り直した）:
  - **活字と手書き**: 問題・カギ・ナンプレの手がかり・ヒントで開いた文字は活字（システムのゴシック）。自分で入れたカナと数字だけ手書きの書体（Klee One 600）とブルーブラックのペンの色。手書きの書体は fontsource の分割ファイルのうちカタカナと数字の 3 つ（約 70KB）だけを `@font-face` の `unicode-range` を絞って読む。手書きで出す文字を増やすなら、その文字が入っている分割ファイルと範囲を足す。
  - **蛍光ペン**は「今いる場所」: 選んでいる語・カーソル・カギ一覧の選択行・ヘッダーとタブの現在地（文字の下半分に太い下線）・ランキングの自分の行・過去の問題の「今日」。
  - **赤ペン**は採点: 誤りの取り消し線と、完答の**花丸**。花丸は完答の印にだけ使う（domtest が確かめる）。線は `src/lib/hanamaru.ts` が作り、`Layout.astro` が `<symbol>` に 1 回だけ書き出して `ui.ts` の `hanamaruSvg` が `<use>` で参照する。盤面ではいま解けたときだけ一筆で描く（サイトで唯一、操作なしで動くもの。動きを減らす設定では描いた後の姿だけ）。
  - 入口は今日の盤面の小さな絵が主役（黒マス・手がかり・自分の書き込み・完答の花丸）。途中保存も結果も無い日は、黒マスの配置のためにクロスワードの今日の問題（解答なし）を 1 回聞く。
- 配色はトークン（`globals.css` の `:root`）経由だけ。ダークは `prefers-color-scheme: dark` で上書き。文字は 4.5:1、黒マスと白マスは 3:1 以上（値を変えたら測り直す）。状態は色だけで区別しない（カーソルは内枠、誤りは取り消し線、ヒントは右上の三角）。文字の大きさは 12 / 14 / 16 / 18 / 24 / 36px の段だけ。
- 確認ダイアログ（`ui.ts` の `confirmAction`）は body 直下に 1 つ。jsdom には `showModal`/popover が無いので、`openDialog`/`togglePopover` は属性の切り替えで代用する。
- 過去の問題の在庫警告は `xword:admin=1` を入れた端末だけに出る。

### 作問ルール（生成器が強制するもの）

ニコリ式のハード制約: 黒マスを縦横に連続させない／白マスを分断しない／単語は 2 文字以上／同じ語を 2 回使わない／小さい仮名は大きく、濁点は区別、「ー」は 1 マス／ン・ー で始まる語なし／四隅は白／180° 点対称／黒マス ≤ 12。
品質: difficulty 1 の語は 10 日空ける（難語は下記の間隔反復）／1 文字が白マスの 25% を超えない／カギに答えの表記・読み・同じ問題の他の答えを含めない／二重解の恐れは warning（preview.html で目視）。

### 難易度（`scripts/gen/level.ts` の `DEFAULT_PROFILE` が唯一の調整点）

難易度のレバーは **カギ ＞ 語 ＞ 盤面**（NYT の編集者は同じ語でもカギを曜日に合わせて書き換える）。曜日差は付けず毎日同じ配分。

- カギは 3 レベル。`clues`（lv1 直接）/ `clues2`（lv2 ひとひねり）/ `clues3`（lv3 ひねり、交差のマスと合わせて解く前提）。1 問の目標配分は lv1 24% / lv2 48% / lv3 28%。
- 公平性（生成器が強制）: lv3 カギは **全マスが交差している語だけ**、lv2 は片方向マス 1 つまで、二重解注意が出た語は lv1 のまま、2 文字語は両マス交差でなければ lv1。**実効難易度 3（lv3 カギ or difficulty 3 の語）同士は交差しない**。difficulty 3 の語は 1 問 ≤ 2 で完全交差の位置のみ。難語ほどカギは直球（difficulty 2 → lv2 まで、3 → lv1 のみ）。
- 配分が満たせない日は warning（カギの網羅率が育つまでは起こり得る）。`npm run bankstats` で lv2 欠・lv3 欠・難語在庫・頻出語を数える。カギの書き方は `../xword-private/CLUES.md`。

### 語彙が増える出題（difficulty ≥ 2 の語の扱い。algo 3）

解く人が「知っている語を入れるだけ」で終わらず、毎日 1〜2 語ずつ語彙が増えるようにする。根拠は語彙習得の研究（未知語は全体の 2〜5% が最適 — Hu & Nation 2000／語と意味が同時に目に入る noticing → 想起 → 別文脈での再会で定着 — Nation／答えを丸ごと見せると想起が消える — Involvement Load, Laufer & Hulstijn 2001／3 日→2 週→1 ヶ月半の分散反復）と、クロスワード制作の定石（難語同士を交差させない Natick 禁止、難語のカギは情報量多く直接に）。

- **新出語** = 履歴（`../xword-private/out/`）に一度も出ていない難語。1 問 1〜2 語（`targetNew` 2、`maxNew` 2）。**全マスが交差する位置だけ**に置き、**新出同士は交差しない**、カギは **lv1 のみ**（初めて会う語は意味の分かる直接カギで）。新出が 1 語も入らない候補は保留し、他のテンプレートを少し試す。
- **復習語** = 過去に出た難語が間隔反復で戻ってきたもの。1 問 1〜2 語（`targetReview` 2）。カギは前回の次の番号で、lv2 を優先（別の角度で再会させる）。使用回数 n に応じて `history.ts` の `HARD_SCHEDULE`: n=1 → 3〜7 日後がウィンドウ（それまで除外）、n=2 → 14〜30 日後、n≥3 → 45 日空ける。ウィンドウ内の語を埋めで最優先する。
- 難語の合計は `maxHard` 5 まで（難語ばかりになると lv3 カギを置ける語が無くなる）。難語在庫（未出題の難語数）は `npm run bankstats` が出す。1 日 2 語なら 371 語で約半年。在庫が減ったら `words/*.json` に difficulty 2 の語を足す（固有名詞・雑学ではなく、知って得する一般語彙を）。

## セットアップ（初回のみ）

### 1. Supabase プロジェクト（無料枠）

1. https://supabase.com で新規プロジェクト作成（リージョン ap-northeast-1）
2. **ログインを全部止める**（Supabase Auth は使わない。止めないとメールでの新規登録が既定で開いていて、誰でも任意のメールアドレスで利用者を作れる）
   - Authentication > Sign In / Providers: 「Allow new users to sign up」を OFF、Email プロバイダも OFF（Google・匿名も OFF のまま）
3. SQL Editor で **順番に** 実行: `supabase/migrations/001_schema.sql` → `002` → `003` → `004` → `005` → `006` → `007`
4. **006 の直後に** NG 語を入れる（入れるまでは名前の NG 検査が空）: `npm run push -- --ng --sql > ../xword-private/ng_words.sql` → SQL Editor に貼って実行（一覧が会話の記録に残らないよう MCP では流さない）。最後の `select` で件数を確認

### 2. ローカル

```bash
cp .env.example .env   # Settings > API の URL / anon key / service_role key を記入
npm run gen -- --date <明日> --days 30
open ../xword-private/out/preview.html   # 盤面とカギを目視
npm run push
npm run dev
```

### 3. GitHub Pages

1. 公開リポ `xword` を作成して push（`../xword-private` は **private リポ**として別に push）
2. Settings > Pages > Source を「GitHub Actions」に
3. Settings > Secrets and variables > Actions > **Variables**: `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY`
4. main へ push すると `deploy.yml` が test → build → deploy。`keepalive.yml` が毎日 RPC を叩いて無料枠の一時停止を防ぐ

### セキュリティ確認（anon key で叩いて全部拒否されること）

```bash
set -a; . ./.env; set +a; U=$PUBLIC_SUPABASE_URL; K=$PUBLIC_SUPABASE_ANON_KEY   # キーを画面に出さない
H=(-H "apikey: $K" -H "Authorization: Bearer $K" -H "Content-Type: application/json")
curl -s "$U/auth/v1/settings" -H "apikey: $K"                                                  # → "disable_signup":true、external は全部 false
# ↓ 新規登録を止めた「後」にだけ叩く（止める前だと本当に利用者が作られる。settings で disable_signup:true を確かめてから）
curl -s "$U/auth/v1/signup" -X POST "${H[@]}" -d '{"email":"probe@example.com","password":"x-probe-123456"}'   # → signup_disabled
curl -s "$U/rest/v1/puzzles?select=*" "${H[@]}"                                                 # → 42501（007 で表の権限も剥がした。それまでは [] ＝ RLS で 0 行）
curl -s "$U/rest/v1/record_books?select=*" "${H[@]}"                                            # → 42501 permission denied
curl -s "$U/rest/v1/solves?select=*" "${H[@]}"                                                  # → 42501 permission denied
curl -s "$U/rest/v1/rpc/book_for" -X POST "${H[@]}" -d '{"p_code":"0000000000000000"}'          # → 権限なし（内部関数）
curl -s "$U/rest/v1/rpc/sync_results" -X POST "${H[@]}" -d '{"p_code":"0000000000000000"}'      # → BAD_CODE
curl -s "$U/rest/v1/rpc/get_puzzle" -X POST "${H[@]}" -d '{"p_date":"2099-01-01"}'              # → PUZZLE_NOT_AVAILABLE
# ランキング（006）
curl -s "$U/rest/v1/puzzle_opens?select=*" "${H[@]}"                                            # → 42501
curl -s "$U/rest/v1/ranking_entries?select=*" "${H[@]}"                                         # → 42501
curl -s "$U/rest/v1/ng_words?select=*" "${H[@]}"                                                # → 42501（NG 語の一覧は見えない）
curl -s "$U/rest/v1/record_books?select=display_name,ranking_banned" "${H[@]}"                  # → 42501
curl -s -X PATCH "$U/rest/v1/record_books?ranking_banned=eq.true" "${H[@]}" -d '{"ranking_banned":false}'   # → 42501
curl -s "$U/rest/v1/rpc/ng_hit" -X POST "${H[@]}" -d '{"p":"x"}'                                 # → 権限なし（内部関数）
curl -s "$U/rest/v1/rpc/fold_name" -X POST "${H[@]}" -d '{"p":"x"}'                              # → 権限なし（内部関数）
curl -s "$U/rest/v1/rpc/open_puzzle" -X POST "${H[@]}" -d "{\"p_date\":\"$(TZ=Asia/Tokyo date +%F)\",\"p_code\":\"0000000000000000\"}"   # → BAD_CODE
curl -s "$U/rest/v1/rpc/set_ranking_name" -X POST "${H[@]}" -d '{"p_code":"0000000000000000","p_name":"テスト"}'   # → BAD_CODE
curl -s "$U/rest/v1/rpc/get_ranking" -X POST "${H[@]}" -d '{}'                                   # → date/today/total/rows/me:null だけ（id・ハッシュなし）
curl -s "$U/rest/v1/rpc/get_ranking" -X POST "${H[@]}" -d '{"p_date":"2099-01-01"}'              # → PUZZLE_NOT_AVAILABLE
# ナンプレ（007）
for t in nanpure_puzzles nanpure_solves nanpure_opens nanpure_ranking_entries; do curl -s "$U/rest/v1/$t?select=*" "${H[@]}"; echo; done   # → 全部 42501
curl -s "$U/rest/v1/rpc/nanpure_get_puzzle" -X POST "${H[@]}" -d '{}'                            # → date と puzzle{date,givens,level} だけ（solution が無い）
curl -s "$U/rest/v1/rpc/nanpure_get_puzzle" -X POST "${H[@]}" -d '{"p_date":"2099-01-01"}'       # → PUZZLE_NOT_AVAILABLE
curl -s "$U/rest/v1/rpc/nanpure_score" -X POST "${H[@]}" -d '{"p_solution":"x","p_givens":"x","p_cells":"x"}'   # → 権限なし（内部関数）
curl -s "$U/rest/v1/rpc/nanpure_sync" -X POST "${H[@]}" -d '{"p_code":"0000000000000000"}'      # → BAD_CODE
# 連続日数（008。本番名 009_streak_ranking）
curl -s "$U/rest/v1/rpc/streak_runs" -X POST "${H[@]}" -d '{"p_game":"crossword"}'               # → 権限なし（内部関数。記録帳 id 付きの全員分）
curl -s "$U/rest/v1/rpc/streak_ranking" -X POST "${H[@]}" -d '{"p_game":"crossword"}'            # → today/total/rows/me:null だけ（id・ハッシュなし）
curl -s "$U/rest/v1/rpc/streak_ranking" -X POST "${H[@]}" -d '{"p_game":"x"}'                    # → BAD_GAME
curl -s "$U/rest/v1/rpc/streak_ranking" -X POST "${H[@]}" -d '{"p_game":"nanpure","p_code":"0000000000000000"}'   # → BAD_CODE
```

## 運用

- **月 1 回**: `npm run gen -- --date <最終日の翌日> --days 30` → `preview.html` を目視（変なカギ・二重解の警告）→ `npm run push`
- **ナンプレも月 1 回**: `npm run gen:nanpure -- --date <最終日の翌日> --days 30` → `../xword-private/nanpure/out/preview.html` を目視 → `npm run push -- --game nanpure --sql > ../xword-private/nanpure/push.sql`（必ずファイルへ）→ SQL Editor か MCP で流す。公開済みの日は DB が変更を拒否する（作り直せるのは明日以降だけ）
- 問題の在庫が 7 日を切ると「過去の問題」ページ下部に注意書きが出る（ゲームごと。`xword:admin=1` の端末だけ）
- 公開済み（JST 今日以前）の問題は解答を変更できない（DB トリガー）。カギの文言だけなら `gen --force` → `push --force` で差し替え可
- `../xword-private/` を失うと語彙とクールダウン履歴を失う。private リポに必ず push する
- 語彙を増やすときは `words/*.json` に追記 → `npm run bankstats` で lint と偏りを確認
- **ランキングの荒らし**（SQL Editor で。同じ名前があり得るので、日付とタイムで見分けてから id で操作する）:
  ```sql
  -- 探す
  select b.id, b.display_name, r.puzzle_date, r.sec, r.reveals, r.checks, r.solved_at
  from record_books b join ranking_entries r on r.book_id = b.id
  where b.display_name = 'その名前' order by r.puzzle_date desc;
  update record_books set display_name = null where id = '<id>';      -- 名前を消す（全部の日から外れる。付け直せばまた載る）
  update record_books set ranking_banned = true where id = '<id>';    -- 掲載停止（名前を付け直しても載らない）
  delete from ranking_entries where book_id = '<id>' and puzzle_date = '<日付>';   -- 1 日分だけ外す
  -- NG 語を足したら、既にある名前を洗い出す
  select id, display_name from record_books where ng_hit(display_name);
  -- ナンプレは表の名前だけ違う（名前を消す・掲載停止は record_books なので両方のゲームに効く）
  delete from nanpure_ranking_entries where book_id = '<id>' and puzzle_date = '<日付>';
  ```
- ランキングを戻すとき: フロントを revert して push → SQL Editor で `005_transfer_code.sql` の `check_grid` の定義（`create or replace function check_grid` から `$$;` まで）だけを流す（ランキングへの書き込みが止まる。表は残してよい）
- 連続日数のランキングだけを戻すとき: フロントを revert して push → SQL Editor で `drop function streak_ranking(text, text); drop function streak_runs(text);`（表は足していないので、消えるのは関数だけ）
