import type { XTermFrontend } from "tabby-terminal";
import type { HighlightProfile } from "./api";
import { applyStyle } from "./cell-style";
import { createMatcher } from "./highlight-matcher";

type Terminal = XTermFrontend["xterm"];
type Renderer = { renderRows(start: number, end: number): void };
type Match = ReturnType<typeof createMatcher>;

// Keep xterm 5's private rendering surface here. The public decoration API only
// supports colors and cannot represent the rest of the terminal's SGR styles.
interface Row {
  clone(): Row;
  loadCell(x: number, cell: any): any;
  setCell(x: number, cell: any): void;
}
interface Core {
  buffer: { lines: { get(row: number): Row } };
  _renderService: {
    _renderer: { value: Renderer };
    setRenderer(renderer: Renderer): void;
  };
}

// Restore inherited methods as inherited, without clobbering later hooks.
function hook<T, K extends keyof T>(target: T, key: K, replacement: T[K]) {
  const previous = target[key];
  const own = Object.prototype.hasOwnProperty.call(target, key);
  target[key] = replacement;
  return () => {
    if (target[key] !== replacement) return;
    if (own) target[key] = previous;
    else delete target[key];
  };
}

export class DisplayHighlight {
  private term?: Terminal;
  private profile?: HighlightProfile;
  private disableAlternate = false;
  private match?: Match;
  private cache = new Map<number, { text: string; hits: ReturnType<Match>; winners: number[] }>();
  private detachRenderer?: () => void;
  private detachService?: () => void;
  private waiting?: { dispose(): void };

  constructor(private report: (message: string) => void = console.warn) {}

  sync(term?: Terminal, profile?: HighlightProfile, disableAlternate = false): boolean {
    if (this.term === term && this.profile === profile && this.disableAlternate === disableAlternate) {
      return !!this.match;
    }
    this.dispose();
    this.term = term;
    this.profile = profile;
    this.disableAlternate = disableAlternate;
    if (!term || !profile?.keywords.some(k => k.enabled)) return false;
    this.match = createMatcher(profile, this.report);
    const core = (term as unknown as { _core: Core })._core;
    if (core && !core._renderService && term.onRender) {
      // Tabby can attach the session before Terminal.open creates its renderer.
      this.waiting = term.onRender(() => {
        this.waiting.dispose();
        this.waiting = undefined;
        this.attach(term, core);
      });
    } else {
      this.attach(term, core);
    }
    return !!this.match;
  }

  private fallback(error: unknown) {
    // Remember the failed binding until the configuration or terminal changes.
    this.unhook();
    this.report(`[Highlight] xterm rendering unavailable, using ANSI: ${error}`);
  }

  private attach(term: Terminal, core: Core) {
    try {
      const service = core?._renderService;
      const row = core?.buffer?.lines?.get?.(0);
      if (!service?.setRenderer || !row?.clone || !row.loadCell || !row.setCell ||
          !term.buffer?.active?.getNullCell || !term.refresh) {
        throw new Error("Unsupported renderer API");
      }
      const bind = () => {
        this.detachRenderer?.();
        const renderer = service._renderer.value;
        const render = renderer.renderRows.bind(renderer);
        this.detachRenderer = hook(renderer, "renderRows", (start, end) => {
          if (!this.match || (this.disableAlternate && term.buffer.active.type === "alternate")) {
            return render(start, end);
          }
          let restore: () => void;
          try {
            const view = this.prepare(term, core, start, end);
            const lines = core.buffer.lines;
            const get = lines.get.bind(lines);
            restore = hook(lines, "get", i => view.rows.get(i) ?? get(i));
            start = view.start;
            end = view.end;
          } catch (error) {
            this.fallback(error);
            return render(start, end);
          }
          // The parser, selection and scrollback always keep the original cells.
          try {
            render(start, end);
          } finally {
            restore();
          }
        });
      };
      bind();
      const setRenderer = service.setRenderer.bind(service);
      this.detachService = hook(service, "setRenderer", renderer => {
        setRenderer(renderer);
        try {
          bind();
        } catch (error) {
          this.fallback(error);
        }
      });
      term.refresh(0, term.rows - 1);
    } catch (error) {
      this.fallback(error);
    }
  }

  private styles(first: number, text: string) {
    const previous = this.cache.get(first);
    if (previous?.text === text) return previous;
    if (!text) {
      this.cache.delete(first);
      return undefined;
    }
    const hits = this.match(text);
    const winners: number[] = [];
    hits.forEach(({ start, end }, rank) => {
      for (let i = start; i < end; i++) winners[i] ??= rank;
    });
    const entry = { text, hits, winners };
    this.cache.set(first, entry);
    return entry;
  }

  private prepare(term: Terminal, core: Core, start: number, end: number) {
    const rows = new Map<number, Row>();
    const buffer = term.buffer.active;
    const top = buffer.viewportY;
    const bottom = top + term.rows;
    let y = top + start;
    // A match completed on the next physical row can recolor the previous one.
    while (y > 0 && buffer.getLine(y)?.isWrapped) y--;
    start = Math.max(0, y - top);
    for (const index of this.cache.keys()) {
      if (index < Math.min(y, top) || index >= bottom) this.cache.delete(index);
    }
    while (y <= top + end && y < buffer.length) {
      const first = y;
      const parts: string[] = [];
      do {
        const line = buffer.getLine(y++);
        const next = buffer.getLine(y);
        const pad = next?.isWrapped && !line.getCell(term.cols - 1)?.getChars() &&
          next.getCell(0)?.getWidth() === 2;
        parts.push(line.translateToString(!next?.isWrapped, 0, pad ? term.cols - 1 : term.cols));
      } while (buffer.getLine(y)?.isWrapped);
      const entry = this.styles(first, parts.join(""));
      if (!entry?.hits.length) continue;
      const { winners, hits } = entry;
      let offset = 0;
      for (let row = first; row < Math.min(y, bottom); row++) {
        const limit = offset + parts[row - first].length;
        if (row >= top) {
          const line = buffer.getLine(row);
          let copy: Row | undefined;
          for (let x = 0; x < term.cols && offset < limit;) {
            const cell = line.getCell(x);
            const width = cell.getWidth() || 1;
            const units = cell.getChars().length || 1;
            // A JS index can point at a combining mark or a low surrogate.
            let rank = winners[offset] ?? Infinity;
            for (let i = 1; i < units; i++) rank = Math.min(rank, winners[offset + i] ?? Infinity);
            if (rank !== Infinity) {
              copy ??= core.buffer.lines.get(row).clone();
              for (let col = x; col < Math.min(x + width, term.cols); col++) {
                const styled = copy.loadCell(col, buffer.getNullCell());
                applyStyle(styled, hits[rank].keyword);
                copy.setCell(col, styled);
              }
            }
            x += width;
            offset += units;
          }
          if (copy) rows.set(row, copy);
        }
        offset = limit;
      }
    }
    return { rows, start, end: Math.min(term.rows - 1, y - top - 1) };
  }

  private unhook() {
    this.waiting?.dispose();
    this.waiting = undefined;
    this.detachRenderer?.();
    this.detachRenderer = undefined;
    this.detachService?.();
    this.detachService = undefined;
    this.match = undefined;
    this.cache.clear();
  }

  dispose() {
    const term = this.term;
    const repaint = !!this.detachRenderer;
    this.unhook();
    this.term = undefined;
    this.profile = undefined;
    if (repaint) term.refresh(0, term.rows - 1);
  }
}
