const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

function loadSource(file, imports = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      experimentalDecorators: true,
      esModuleInterop: true,
    },
  });
  const exports = {};
  new Function("require", "exports", outputText)((name) => imports[name] ?? require(name), exports);
  return exports;
}

class SessionMiddleware {
  feedFromSession(data) {
    this.output = data.toString();
  }
}

const HighlightMiddleware = loadSource("highlight.middleware.ts", {
  "./source-formatting": loadSource("source-formatting.ts"),
  "tabby-terminal": { SessionMiddleware },
  "tabby-core": { LogService: "log", ConfigService: "config", TranslateService: "translate" },
  "ngx-toastr": { ToastrService: "toast" },
}).default;

const escape = "\x1b";
const highlight = (text) =>
  [...text].map((char) => `${escape}[38;5;203m${char}${escape}[39m`).join("");

function session(keyword = {}) {
  const services = {
    log: { create: () => ({}) },
    config: { store: { highlightPlugin: { advanced: {} } } },
  };
  const middleware = new HighlightMiddleware(
    { get: (name) => services[name] },
    {
      highlightProfile: {
        keywords: [
          {
            text: "(?<!\\w)error(?!\\w)",
            enabled: true,
            isRegExp: true,
            foreground: true,
            foregroundColor: "203",
            ...keyword,
          },
        ],
      },
    },
  );
  return (input) => {
    middleware.feedFromSession(Buffer.from(input));
    return middleware.output;
  };
}

test("keeps source ANSI across writes and highlights plain text after reset", () => {
  const write = session();
  assert.equal(write(`${escape}[3`), `${escape}[3`);
  assert.equal(write("2merror remains\r\nerror"), "2merror remains\r\nerror");
  assert.equal(write(`${escape}[39merror(21)`), `${escape}[39m${highlight("error")}(21)`);
});

test("preserves indexed, truecolour, background and inverse styles", () => {
  for (const style of ["95", "38;5;99", "38;2;0;39;40", "38:2::0:39:40", "48;2;0;0;0", "7"]) {
    const input = `${escape}[${style}m error${escape}[0m error`;
    assert.equal(session()(input), `${escape}[${style}m error${escape}[0m ${highlight("error")}`);
  }
});

test("leaves OSC content intact and matches visible text following it", () => {
  const write = session();
  assert.equal(write(`${escape}]0; error`), `${escape}]0; error`);
  assert.equal(write(` continued${escape}`), ` continued${escape}`);
  assert.equal(write("\\error"), `\\${highlight("error")}`);
});

test("keeps raw input offsets for programmable matchers", () => {
  const write = session({
    isJS: true,
    text: "function highlight(input) { return [input.lastIndexOf('e')]; }",
  });
  const input = `${escape}[32me${escape}[39m e`;
  assert.equal(write(input), `${escape}[32me${escape}[39m ${highlight("e")}`);
});
