interface OutputView {
  text: string;
  offsets?: number[];
  guarded?: Uint8Array;
}

// Keep source SGR state across session writes. Generated highlight sequences are never fed back here.
export class SourceFormatting {
  #styles = new Set<string>();
  #savedStyles = new Set<string>();
  #mode = "";
  #params = "";
  #osc = false;

  scan(input: string): OutputView {
    if (!this.#mode && !/[\x1b\x90\x98\x9b\x9d-\x9f]/u.test(input)) {
      return { text: this.#styles.size ? "" : input };
    }

    let text = "";
    const offsets: number[] = [];
    const guarded = new Uint8Array(input.length);
    for (let index = 0; index < input.length; index++) {
      const char = input[index];
      if (this.#control(char)) {
        guarded[index] = 1;
        continue;
      }
      if (this.#styles.size) guarded[index] = 1;
      offsets.push(index);
      text += char;
    }
    return { text, offsets, guarded };
  }

  #control(char: string): boolean {
    if (char === "\x18" || char === "\x1a") {
      this.#mode = "";
      return true;
    }
    if (this.#mode === "string" || this.#mode === "string-escape") {
      if (
        char === "\x9c" ||
        (this.#osc && char === "\x07") ||
        (this.#mode === "string-escape" && char === "\\")
      ) {
        this.#mode = "";
      } else if (this.#mode === "string-escape" && char !== "\x1b") {
        // ESC followed by a non-terminator starts a new command in xterm.
        this.#mode = "escape";
        this.#control(char);
      } else {
        this.#mode = char === "\x1b" ? "string-escape" : "string";
      }
      return true;
    }
    if (char === "\x1b") {
      this.#mode = "escape";
      return true;
    }
    if (char === "\x9b" || (this.#mode === "escape" && char === "[")) {
      this.#mode = "csi";
      this.#params = "";
      return true;
    }
    if (/[\x90\x98\x9d-\x9f]/u.test(char) || (this.#mode === "escape" && /[PX\]^_]/u.test(char))) {
      this.#mode = "string";
      this.#osc = char === "]" || char === "\x9d";
      return true;
    }
    if (this.#mode === "csi") {
      if (/[@-~]/u.test(char)) {
        this.#mode = "";
        this.#csi(char, this.#params);
      } else if (/[ -?]/u.test(char) && this.#params.length < 512) {
        this.#params += char;
      }
      return true;
    }
    if (this.#mode === "escape" || this.#mode === "escape-intermediate") {
      if (/[ -/]/u.test(char)) {
        this.#mode = "escape-intermediate";
      } else if (/[0-~]/u.test(char)) {
        if (this.#mode === "escape") {
          if (char === "7") this.#save();
          if (char === "8") this.#restore();
          if (char === "c") {
            this.#styles.clear();
            this.#savedStyles.clear();
          }
        }
        this.#mode = "";
      }
      return true;
    }
    return false;
  }

  #save() {
    this.#savedStyles = new Set(this.#styles);
  }

  #restore() {
    this.#styles = new Set(this.#savedStyles);
  }

  #csi(final: string, params: string) {
    if ((final === "s" && !params) || (final === "h" && params === "?1049")) this.#save();
    if ((final === "u" && !params) || (final === "l" && params === "?1049")) this.#restore();
    if (final === "p" && params === "!") this.#styles.clear();
    if (final !== "m" || !/^[\d;:]*$/u.test(params)) return;

    const values = params.split(";");
    const set = (style: string, enabled: boolean) =>
      enabled ? this.#styles.add(style) : this.#styles.delete(style);
    for (let index = 0; index < values.length; index++) {
      const [base, subparam] = values[index].split(":");
      const code = Number(base);
      if (code === 0) this.#styles.clear();
      else if ((code >= 30 && code <= 39) || (code >= 90 && code <= 97))
        set("foreground", code !== 39);
      else if ((code >= 40 && code <= 49) || (code >= 100 && code <= 107))
        set("background", code !== 49);
      else if (code === 1 || code === 2 || code === 22) set("intensity", code !== 22);
      else if (code === 3 || code === 23) set("italic", code !== 23);
      else if (code === 4 || code === 21 || code === 24)
        set("underline", code !== 24 && subparam !== "0");
      else if (code === 5 || code === 6 || code === 25) set("blink", code !== 25);
      else if (code === 7 || code === 27) set("inverse", code !== 27);
      else if (code === 8 || code === 28) set("invisible", code !== 28);
      else if (code === 9 || code === 29) set("strike", code !== 29);
      else if (code === 53 || code === 55) set("overline", code !== 55);
      else if (code === 58 || code === 59) set("underlineColor", code !== 59);

      // RGB components such as 0 or 39 are colour data, not individual SGR commands.
      if ((code === 38 || code === 48 || code === 58) && subparam === undefined) {
        if (values[index + 1] === "5") index += 2;
        else if (values[index + 1] === "2") index += 4;
      }
    }
  }
}
