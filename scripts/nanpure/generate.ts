// ナンプレの問題生成（日付から決定的）。
// 1) 乱数で完成盤を作る 2) 点対称の組で手がかりを抜く（抜いた後も「答えが 1 つ」かつ「その段階までの技法で解ける」
//    かつ「序盤の打てる手が段階の下限以上」のときだけ抜いたままにする） 3) 段階の条件（level.ts の PROFILE）を満たすまで試す。
// 段階は「解くのに要る一番難しい技法」で決まる（易しい順に技法を試すので、要った段階より下の技法だけでは解けない）。
import { boardString, CELLS, isPointSymmetric, parseBoard } from "../../src/lib/nanpure/board";
import { LEVEL_NAME, levelForDate, PROFILE, type Level } from "../../src/lib/nanpure/level";
import { grade, type Grade } from "../../src/lib/nanpure/logic";
import { countSolutions, randomFull } from "../../src/lib/nanpure/solve";
import { createRng, cyrb53, shuffle } from "../../src/lib/rng";

/** 生成方法の版。上げると同じ日付でも別の問題になる */
export const ALGO_VERSION = "1";

export interface NanpurePuzzle {
  date: string;
  algo: string;
  /** 採用した試行のシード */
  seed: number;
  level: Level;
  /** 81 文字。'0' が空欄 */
  givens: string;
  solution: string;
  /** 判定の要約（preview と集計用） */
  grade: GradeSummary;
  attempts: number;
}

export interface GradeSummary {
  tier: number;
  givens: number;
  initialSingles: number;
  branching: number;
  elimSteps: number;
  tierUses: number[];
  /** 使った技法ごとの回数 */
  techs: Record<string, number>;
}

export const dateSeed = (date: string): number => cyrb53(`nanpure:${date}:${ALGO_VERSION}`);

export function summarize(g: Grade, givens: readonly number[]): GradeSummary {
  const techs: Record<string, number> = {};
  for (const s of g.steps) techs[s.tech] = (techs[s.tech] ?? 0) + 1;
  return {
    tier: g.tier,
    givens: givens.filter((d) => d > 0).length,
    initialSingles: g.initialSingles,
    branching: Math.round(g.branching * 100) / 100,
    elimSteps: g.elimSteps,
    tierUses: g.tierUses,
    techs,
  };
}

/** その段階の問題として合格か（落ちた理由を返す。合格なら null） */
export function rejectReason(level: Level, g: Grade): string | null {
  const p = PROFILE[level];
  if (!g.solved) return "解けない";
  if (g.tier !== level) return `段階が ${g.tier}`;
  if (g.initialSingles < p.minInitialSingles) return "初手のシングルが少ない";
  if (g.branching < p.branching[0] || g.branching > p.branching[1]) return "序盤の打てる手が範囲外";
  const uses = g.tierUses[level]!;
  if (uses < p.tierUses[0] || uses > p.tierUses[1]) return "段階の技法の回数が範囲外";
  if (g.elimSteps > p.maxElimSteps && level > 1) return "消す手が多すぎる";
  return null;
}

/** 1 回の試行: 完成盤を作り、点対称の組で抜けるだけ抜く */
export function digOnce(seed: number, level: Level): { givens: number[]; solution: number[] } {
  const rng = createRng(seed);
  const solution = randomFull(rng);
  const givens = [...solution];
  const pairs: number[][] = [];
  for (let i = 0; i < CELLS / 2; i++) pairs.push(i === CELLS - 1 - i ? [i] : [i, CELLS - 1 - i]);
  pairs.push([Math.floor(CELLS / 2)]); // 中央
  const removed: number[][] = [];
  for (const pair of shuffle(pairs, seed ^ 0x5bd1e995)) {
    for (const i of pair) givens[i] = 0;
    if (countSolutions(givens, 2) === 1 && grade(givens, level).solved) removed.push(pair);
    else for (const i of pair) givens[i] = solution[i]!;
  }
  // 序盤の打てる手が段階の下限に届かなければ、抜いた組を足し戻す（手がかりが増えれば答えは 1 つのまま・易しくなる方向）
  const minBranch = PROFILE[level].branching[0];
  for (const pair of shuffle(removed, seed ^ 0x27d4eb2f)) {
    const g = grade(givens, level);
    if (g.branching >= minBranch && g.initialSingles >= PROFILE[level].minInitialSingles) break;
    for (const i of pair) givens[i] = solution[i]!;
  }
  return { givens, solution };
}

export interface GenerateOptions {
  /** 段階を曜日ではなくこれにする（集計・テスト用） */
  level?: Level;
  maxAttempts?: number;
}

export function generateNanpure(date: string, opts: GenerateOptions = {}): NanpurePuzzle {
  const level = opts.level ?? levelForDate(date);
  const base = dateSeed(date);
  const max = opts.maxAttempts ?? 400;
  for (let k = 0; k < max; k++) {
    const seed = (base + k * 7919) >>> 0;
    const { givens, solution } = digOnce(seed, level);
    const g = grade(givens, 4);
    if (rejectReason(level, g)) continue;
    if (!isPointSymmetric(givens) || countSolutions(givens, 2) !== 1) throw new Error(`${date}: 内部エラー（対称性・一意性）`);
    return {
      date,
      algo: ALGO_VERSION,
      seed,
      level,
      givens: boardString(givens),
      solution: boardString(solution),
      grade: summarize(g, givens),
      attempts: k + 1,
    };
  }
  throw new Error(`${date}: ${LEVEL_NAME[level]}の問題を ${max} 回で作れませんでした（level.ts の PROFILE を見直す）`);
}

/** 保存済みの問題を読み直して検査する（push の前・テスト用）。問題があれば理由の一覧 */
export function validateNanpure(p: Pick<NanpurePuzzle, "givens" | "solution" | "level">): string[] {
  const errs: string[] = [];
  if (!/^[0-9]{81}$/.test(p.givens) || !/^[1-9]{81}$/.test(p.solution)) return ["形式が不正"];
  const g = parseBoard(p.givens);
  const s = parseBoard(p.solution);
  if (g.some((d, i) => d > 0 && d !== s[i])) errs.push("手がかりが解答と一致しない");
  if (!isPointSymmetric(g)) errs.push("点対称でない");
  if (countSolutions(g, 2) !== 1) errs.push("答えが 1 つでない");
  const r = rejectReason(p.level, grade(g, 4));
  if (r) errs.push(`段階の条件: ${r}`);
  return errs;
}
