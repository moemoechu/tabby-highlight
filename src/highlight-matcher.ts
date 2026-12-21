import _ from "lodash";
import type { HighlightJSFunctionResultType, HighlightKeyword, HighlightProfile } from "./api";

// UTF-16 offsets, end exclusive. Consumers use the first hit covering each cell.
export type Hit = { start: number; end: number; keyword: HighlightKeyword };

function patternFor(value: string | RegExp, keyword: HighlightKeyword): RegExp {
  if (typeof value === "string") {
    const source = keyword.isRegExp ? value : _.escapeRegExp(value);
    return new RegExp(source, keyword.isCaseSensitive ? "gd" : "gid");
  }
  if (!(value instanceof RegExp)) {
    throw new TypeError("Invalid highlight result");
  }
  return new RegExp(value.source, value.flags.replace(/[gd]/g, "") + "gd");
}

export function createMatcher(
  profile: HighlightProfile,
  report: (message: string) => void,
): (text: string) => Hit[] {
  const rules: ((text: string, hits: Hit[]) => void)[] = [];
  for (const keyword of profile.keywords) {
    if (!keyword.enabled) continue;
    try {
      const highlight: (text: string) => HighlightJSFunctionResultType = keyword.isJS
        ? new Function("_", `${keyword.text}; return highlight;`)(_)
        : undefined;
      const pattern = keyword.isJS ? undefined : patternFor(keyword.text, keyword);
      const group = keyword.isMatchGroup ? keyword.matchGroup ?? "0" : "0";
      const index = parseInt(group);
      rules.push((text, hits) => {
        let re = pattern;
        if (!re) {
          const result = highlight(text);
          if (result == null) return;
          if (Array.isArray(result)) {
            for (const item of result) {
              const range = typeof item === "number" ? [item, item] : item;
              if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isInteger)) {
                throw new TypeError("Invalid highlight range");
              }
              const [start, last] = range;
              if (!(0 <= start && start <= last && last < text.length)) {
                throw new RangeError("Invalid highlight range");
              }
              hits.push({ start, end: last + 1, keyword });
            }
            return;
          }
          re = patternFor(result, keyword);
        }
        for (const match of text.matchAll(re)) {
          // TypeScript 4.9 lacks the /d indices declaration.
          const indices = (match as any).indices;
          const span = Number.isNaN(index) ? indices.groups?.[group] : indices[index];
          if (span && span[0] < span[1]) hits.push({ start: span[0], end: span[1], keyword });
        }
      });
    } catch {
      report(keyword.isJS
        ? "[Highlight] Something wrong when creating JS Function, please check highlight settings"
        : "[Highlight] Something wrong when creating RegExp, please check highlight settings");
    }
  }
  return text => {
    const hits: Hit[] = [];
    for (const rule of rules) {
      const before = hits.length;
      try {
        rule(text, hits);
      } catch {
        // Discard the entire rule even if only its last range was invalid.
        hits.length = before;
        report("[Highlight] Something wrong when execute JS Function, please check highlight settings");
      }
    }
    return hits;
  };
}
