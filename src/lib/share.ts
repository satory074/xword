// 完答後の共有テキスト（答えを含めない）。
import { fmtDuration } from "./date";

export interface ShareInput {
  date: string;
  durationSec: number;
  checks: number;
  reveals: number;
  streak: number;
  url: string;
  /** 1 行目の先頭（既定は "xword"。ナンプレは "xword ナンプレ"） */
  title?: string;
  /** 日付の後に添える文字（ナンプレは段階名） */
  tag?: string;
  /** ヒントの数え方（クロスワードは開いた文字数、ナンプレは押した回数） */
  hintUnit?: "文字" | "回";
}

export function shareText(s: ShareInput): string {
  const head = [s.title ?? "xword", s.date, s.tag].filter(Boolean).join(" ");
  const lines = [`${head} ✅ ${fmtDuration(s.durationSec)}`];
  const extras: string[] = [];
  if (s.checks > 1) extras.push(`答え合わせ ${s.checks} 回`);
  if (s.reveals > 0) extras.push(`ヒント ${s.reveals} ${s.hintUnit ?? "文字"}`);
  if (s.streak > 1) extras.push(`🔥 ${s.streak} 日連続`);
  if (extras.length) lines.push(extras.join(" / "));
  lines.push(s.url);
  return lines.join("\n");
}
