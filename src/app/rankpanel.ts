// 完成パネルのランキング欄（クロスワードとナンプレで共通）。
// 未連携なら参加の案内だけ（サーバーを呼ばない）。
// 連携中: 載っていれば「今日 N 人中 M 位」、名前があるのに載っていなければ理由、名前が無ければ名前の付け方
import { fmtDateJa, fmtRankTime } from "../lib/date";
import type { Ranking } from "../lib/types";
import { rankingHref, type GameKey } from "./routes";
import { announce, esc, link } from "./ui";

export interface RankPanelOptions {
  game: GameKey;
  date: string;
  /** 今も連携中か（呼び出しの途中で BAD_CODE により外れることがある） */
  linked: () => boolean;
  fetch: () => Promise<Ranking>;
  /** いま解けた（順位を読み上げる） */
  justSolved: boolean;
}

export async function renderRankPanel(box: HTMLElement, o: RankPanelOptions): Promise<void> {
  const rankHref = rankingHref(o.game, o.date);
  const join = `<p class="muted">マイページで引き継ぎコードを発行して名前を付けると、ランキングに載ります。別の端末でも記録を続けられます（<a href="${link("mypage")}">マイページへ</a>）。</p>`;
  if (!o.linked()) {
    box.innerHTML = join;
    return;
  }
  box.innerHTML = `<p class="muted">ランキングを読み込み中…</p>`;
  let r: Ranking;
  try {
    r = await o.fetch();
  } catch {
    box.innerHTML = `<p><a href="${rankHref}">ランキングを見る →</a></p>`;
    return;
  }
  const me = r.me;
  if (!o.linked() || !me) {
    box.innerHTML = join; // 途中でコードが無効になり、連携が外れた
  } else if (me.entry) {
    const day = r.date === r.today ? "今日" : fmtDateJa(r.date).replace(/^\d+年/, "");
    const msg = `${day} ${r.total} 人中 ${me.entry.rank} 位`;
    box.innerHTML = `<p class="solved-rank-line"><b class="tnum">${esc(msg)}</b>
        <span class="muted">（ランキングのタイム <span class="tnum">${fmtRankTime(me.entry.sec)}</span>）</span></p>
      <p><a href="${rankHref}">ランキングを見る →</a></p>`;
    if (o.justSolved) announce(msg);
  } else if (r.date !== r.today) {
    box.innerHTML = `<p><a href="${rankHref}">この日のランキングを見る →</a></p>`;
  } else if (me.name) {
    box.innerHTML = `<p class="muted">この記録はランキングの対象外です（その日のうちに、連携した端末で問題を開いてから解いた記録だけが載ります）。<a href="${rankHref}">ランキングを見る →</a></p>`;
  } else {
    box.innerHTML = `<p class="muted">マイページで名前を付けると、ランキングに載ります（<a href="${link("mypage")}">名前を付ける</a>・<a href="${rankHref}">ランキングを見る</a>）。</p>`;
  }
}
