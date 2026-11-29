// 花丸（赤ペンで描く完答の印）の線。viewBox 0 0 100 100 に、中心の渦巻き → 外側の花びらの輪を一筆で描く。
// Layout.astro がビルド時に 1 回だけ <symbol id="xw-hanamaru"> に書き出し、画面側は <use> で参照する（ui.ts の hanamaruSvg）。
// 花びらは「半径 R の円を回りながら、半径 d で同じ向きに k 倍速で回る点」の軌跡（外トロコイド）。
// d·k が R を少し超えると、内側に小さな輪・外側に丸い花びらができる。半径と d を少し揺らして手描きらしくする。

const R = 30;
const D = 10;
const K = 7;
const SPIRAL_TURNS = 2.1;
const SPIRAL_FROM = 3;
const SPIRAL_TO = 16;
const START = -Math.PI * 0.6;

function f(n: number): string {
  return n.toFixed(1);
}

export function hanamaruPath(): string {
  const pts: string[] = [];
  const N1 = 80;
  for (let i = 0; i <= N1; i++) {
    const t = i / N1;
    const th = START + t * SPIRAL_TURNS * 2 * Math.PI;
    const r = SPIRAL_FROM + (SPIRAL_TO - SPIRAL_FROM) * t;
    pts.push(`${f(50 + r * Math.cos(th))} ${f(50 + r * Math.sin(th))}`);
  }
  const end = START + SPIRAL_TURNS * 2 * Math.PI;
  // 一周より少しだけ多く回して、描き終わりが描き始めに重なるようにする
  const N2 = 300;
  for (let i = 0; i <= N2; i++) {
    const t = end + (i / N2) * 2 * Math.PI * 1.03;
    const ph = K * (t - end);
    const rr = R * (1 + 0.025 * Math.sin(3 * t));
    const dd = D * (1 + 0.06 * Math.sin(2 * t + 1));
    pts.push(`${f(50 + rr * Math.cos(t) + dd * Math.cos(t + ph))} ${f(50 + rr * Math.sin(t) + dd * Math.sin(t + ph))}`);
  }
  return `M${pts.join("L")}`;
}
