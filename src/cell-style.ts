import Color from "color";
import type { HighlightKeyword } from "./api";

interface ExtendedAttrs {
  underlineStyle: number;
  clone(): ExtendedAttrs;
}

interface Cell {
  fg: number;
  bg: number;
  extended: ExtendedAttrs;
}

// xterm.js 5.5.0 common/buffer/Constants.ts: low 26 bits hold color and mode.
const COLOR_MASK = 0x03ffffff;
const PALETTE = 0x02000000;
const RGB = 0x03000000;
const FG = { inverse: 0x04000000, bold: 0x08000000, underline: 0x10000000, invisible: 0x40000000 };
const BG = { italic: 0x04000000, dim: 0x08000000, extended: 0x10000000 };

function withColor(attrs: number, value: string | number): number {
  if (typeof value !== "string" && typeof value !== "number") return attrs;
  const text = String(value).trim();
  if (/^\d+$/.test(text)) {
    const index = Number(text);
    return index <= 255 ? (attrs & ~COLOR_MASK) | PALETTE | index : attrs;
  }
  try {
    const hex = Color(text).hex();
    return (attrs & ~COLOR_MASK) | RGB | parseInt(hex.slice(1), 16);
  } catch {
    return attrs;
  }
}

// Apply only the winning rule to a scratch cell loaded from the cloned row.
export function applyStyle(cell: Cell, keyword: HighlightKeyword): void {
  const { foregroundColor = "0", backgroundColor = "1", underlineStyle = "1" } = keyword;
  if (keyword.foreground) cell.fg = withColor(cell.fg, foregroundColor);
  if (keyword.background) cell.bg = withColor(cell.bg, backgroundColor);
  if (keyword.bold) cell.fg |= FG.bold;
  if (keyword.inverse) cell.fg |= FG.inverse;
  if (keyword.invisible) cell.fg |= FG.invisible;
  if (keyword.italic) cell.bg |= BG.italic;
  if (keyword.dim) cell.bg |= BG.dim;
  if (keyword.underline) {
    // loadCell shares the buffer's extended attributes, including OSC 8 links.
    cell.extended = cell.extended.clone();
    cell.extended.underlineStyle = /^[1-5]$/.test(underlineStyle) ? Number(underlineStyle) : 1;
    cell.fg |= FG.underline;
    cell.bg |= BG.extended;
  }
}
