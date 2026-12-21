const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const ts = require("typescript");

const source = readFileSync(require.resolve("../src/cell-style.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
});
const styles = {};
new Function("exports", "require", outputText)(styles, require);
const { applyStyle } = styles;

const shared = Object.freeze({
  underlineStyle: 2, underlineColor: 0x03123456, urlId: 42, underlineVariantOffset: 3,
  clone() { return { ...this }; },
});

test("unselected properties inherit ANSI attributes, including for a styleless winner", () => {
  const cell = { fg: 0xb3123456, bg: 0x76000009, extended: shared };
  const before = { ...cell };
  applyStyle(cell, { foreground: false, foregroundColor: "1", underline: false, underlineStyle: "3" });
  assert.deepEqual(cell, before);
  applyStyle(cell, { bold: true, dim: true });
  assert.equal(cell.fg >>> 0, 0xbb123456);
  assert.equal(cell.bg, 0x7e000009);
  assert.equal(cell.extended, shared);
});

test("all 256 palette indices replace only the color and mode on both channels", () => {
  for (let i = 0; i <= 255; i++) {
    const cell = { fg: 0x23ffffff, bg: 0x43ffffff };
    applyStyle(cell, { foreground: true, foregroundColor: `${i}`, background: true, backgroundColor: i });
    assert.equal(cell.fg, 0x22000000 + i);
    assert.equal(cell.bg, 0x42000000 + i);
  }
});

test("custom colors combine with all flags and each native underline without mutating links", () => {
  for (const style of [undefined, "1", "2", "3", "4", "5"]) {
    const cell = { fg: 0x020000ff, bg: 0x120000ff, extended: shared };
    applyStyle(cell, {
      foreground: true, foregroundColor: "#abc", background: true, backgroundColor: "rgb(1, 2, 3)",
      bold: true, italic: true, dim: true, inverse: true, invisible: true,
      underline: true, underlineStyle: style,
    });
    assert.equal(cell.fg, 0x5faabbcc);
    assert.equal(cell.bg, 0x1f010203);
    assert.notEqual(cell.extended, shared);
    assert.deepEqual(cell.extended, { ...shared, underlineStyle: Number(style ?? 1) });
  }
});

test("underline alone enables extended attributes on a plain cell", () => {
  const cell = { fg: 0, bg: 0, extended: { clone() { return { underlineStyle: 0 }; } } };
  applyStyle(cell, { underline: true, underlineStyle: "3" });
  assert.equal(cell.fg, 0x10000000);
  assert.equal(cell.bg, 0x10000000);
  assert.equal(cell.extended.underlineStyle, 3);
});

test("bad colors leave the channel intact and do not suppress other styles", () => {
  for (const value of ["", "-1", "256", "1.5", "12oops", "#xyz", null, {}]) {
    const cell = { fg: 0x03123456, bg: 0x0200000a };
    applyStyle(cell, { foreground: true, foregroundColor: value, background: true, backgroundColor: value, italic: true });
    assert.equal(cell.fg, 0x03123456);
    assert.equal(cell.bg, 0x0600000a);
  }
});
