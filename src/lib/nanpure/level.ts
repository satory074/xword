// ナンプレの段階（難易度）。**難易度の調整点はここだけ**（生成器・画面・遊び方の文言がここを読む）。
// 段階は「解くのに要る一番難しい技法」で決め（手がかりの数では決めない）、さらに序盤の打てる手の多さ・手数で絞る。
// 根拠（Pelánek 2014 ほか）は README「ナンプレの難易度」。
import type { Tier } from "./logic";

export type Level = Tier;

export const LEVEL_NAME: Record<Level, string> = { 1: "初級", 2: "中級", 3: "上級", 4: "難問" };

/** 遊び方に書く、段階ごとに使う技法 */
export const LEVEL_TECHS: Record<Level, string> = {
  1: "シングル（入る数字が 1 つだけのマス・入る場所が 1 つだけの数字）だけで解けます",
  2: "初級に加えて、ブロックと行・列の候補の絞り込み（ポインティング・クレーミング）を使います",
  3: "中級に加えて、ペア・トリプル（ネイキッド・ヒドゥン）を使います",
  4: "上級に加えて、X-Wing・XY-Wing・スカイスクレイパー・2-String Kite のどれかを 1〜2 回使います",
};

/** 曜日 → 段階。月火 初級、水木 中級、金土 上級、日 難問 */
const BY_WEEKDAY: Level[] = [4, 1, 1, 2, 2, 3, 3];

export function levelForDate(date: string): Level {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return BY_WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
}

export interface LevelProfile {
  /** 最初の局面でシングルで決まるマスの最小数（いきなり手詰まりにしない） */
  minInitialSingles: number;
  /** 序盤 25 手の、各局面でシングルで決まるマスの数の平均の範囲 */
  branching: [number, number];
  /** その段階の技法を使う回数の範囲（「その段階の技法が要る」は最小 1 で表す） */
  tierUses: [number, number];
  /** 消すだけの手（tier 2 以上）の合計の上限（長いだけの問題を難しいと呼ばない） */
  maxElimSteps: number;
}

/**
 * 範囲は、この生成器で抜けるだけ抜いた候補（段階ごと 200 個）の分布を見て決めた（2026-11-18）:
 *   序盤の打てる手の平均（その段階になった候補の 10% 点 / 中央値）: 初級 4.2 / 6.3、中級 2.5 / 3.6、上級 1.7 / 2.4、難問 2.8 / 4.3
 *   その段階になる割合: 初級 100%、中級 7.5%、上級 3%、難問 15%（1 回 約 7 ms なので数百回試せる）
 * 公開後は `npm run nanpure:stats` の段階ごとの解答時間を見て直す（出した日の表示は変えない）
 */
export const PROFILE: Record<Level, LevelProfile> = {
  1: { minInitialSingles: 3, branching: [4.5, 99], tierUses: [1, 99], maxElimSteps: 0 },
  2: { minInitialSingles: 3, branching: [2.5, 99], tierUses: [1, 6], maxElimSteps: 6 },
  3: { minInitialSingles: 1, branching: [1.5, 99], tierUses: [1, 5], maxElimSteps: 10 },
  4: { minInitialSingles: 1, branching: [1.5, 99], tierUses: [1, 2], maxElimSteps: 12 },
};
