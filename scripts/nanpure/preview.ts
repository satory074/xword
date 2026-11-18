// 目視確認用 preview.html（解答入り。公開しない）。手がかりは太字、解答は薄く。段階と判定の要約を添える。
import { LEVEL_NAME } from "../../src/lib/nanpure/level";
import { techName, type TechId } from "../../src/lib/nanpure/logic";
import type { NanpurePuzzle } from "./generate";

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function renderNanpurePreview(puzzles: NanpurePuzzle[]): string {
  const blocks = puzzles.map((p) => {
    let table = "<table class=g>";
    for (let r = 0; r < 9; r++) {
      table += "<tr>";
      for (let c = 0; c < 9; c++) {
        const i = r * 9 + c;
        const given = p.givens[i] !== "0";
        const cls = [given ? "k" : "s", c % 3 === 2 && c < 8 ? "rb" : "", r % 3 === 2 && r < 8 ? "bb" : ""].filter(Boolean).join(" ");
        table += `<td class="${cls}">${p.solution[i]}</td>`;
      }
      table += "</tr>";
    }
    table += "</table>";
    const g = p.grade;
    const techs = Object.entries(g.techs)
      .map(([k, n]) => `${esc(techName(k as TechId))} ×${n}`)
      .join("、");
    return `<section><h2>${esc(p.date)} ${esc(LEVEL_NAME[p.level])}</h2>${table}
      <p>手がかり ${g.givens}・初手のシングル ${g.initialSingles}・序盤の打てる手 ${g.branching}・消す手 ${g.elimSteps}・試行 ${p.attempts}</p>
      <p class=t>${techs}</p></section>`;
  });
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><title>ナンプレ preview</title>
<style>
body{font-family:system-ui,sans-serif;margin:1rem;background:#f7f3ea;color:#1d1b17}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:1rem}
section{background:#fff;padding:.75rem;border-radius:8px}
h2{font-size:1rem;margin:0 0 .5rem}
.g{border-collapse:collapse;border:2px solid #1d1b17}
.g td{width:28px;height:28px;text-align:center;border:1px solid #bbb;font-size:15px}
.g td.k{font-weight:800}
.g td.s{color:#b9b2a5}
.g td.rb{border-right:2px solid #1d1b17}
.g td.bb{border-bottom:2px solid #1d1b17}
p{font-size:12px;margin:.4rem 0 0}
.t{color:#665f53}
</style>
<h1>ナンプレ preview（${puzzles.length} 問・解答入り。公開しない）</h1>
<main>${blocks.join("\n")}</main></html>
`;
}
