// ナンプレの採点。SQL の nanpure_score（supabase/migrations/007_nanpure.sql）の鏡像。順序や記号を変えるときは両方同時に
// （sqltest がランダムな盤面で両方の結果を突き合わせる）。
// mask は 81 文字: 'g' 手がかり / '1' 正解 / '0' 誤り / '_' 空欄。total は手がかり以外のマスの数。

export interface NanpureScore {
  mask: string;
  correct: number;
  total: number;
}

/** 手がかりのマスの数字が手がかりと違えば null（サーバーは INVALID_CELLS で拒否する） */
export function scoreNanpure(solution: string, givens: string, cells: string): NanpureScore | null {
  if (!/^[1-9]{81}$/.test(solution) || !/^[0-9]{81}$/.test(givens) || !/^[0-9]{81}$/.test(cells)) return null;
  let mask = "";
  let correct = 0;
  let total = 0;
  for (let i = 0; i < 81; i++) {
    const g = givens[i]!;
    const ch = cells[i]!;
    if (g !== "0") {
      if (ch !== g) return null;
      mask += "g";
      continue;
    }
    total++;
    if (ch === "0") mask += "_";
    else if (ch === solution[i]) {
      mask += "1";
      correct++;
    } else mask += "0";
  }
  return { mask, correct, total };
}
