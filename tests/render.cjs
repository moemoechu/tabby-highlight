// Optional browser check: set CHROME to an executable and NODE_PATH to a directory
// with playwright-core, @xterm/xterm 5.5.0, addon-webgl 0.17.0, addon-canvas 0.6.0.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const webpack = require("webpack");
const { chromium } = require("playwright-core");

async function build(dir) {
  const config = (await import("../webpack.config.mjs")).default();
  await new Promise((resolve, reject) => webpack({
    ...config,
    entry: "./src/display-highlight.ts",
    output: { filename: "display.js", path: dir, library: "Plugin" },
  }, (err, stats) => {
    if (err) reject(err);
    else if (stats.hasErrors()) reject(Error(stats.toString("errors-only")));
    else resolve();
  }));
}

async function check(browser, dir, mode) {
  const page = await browser.newPage({ viewport: { width: 580, height: 400 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addStyleTag({ path: require.resolve("@xterm/xterm/css/xterm.css") });
  for (const name of ["xterm", "addon-canvas", "addon-webgl"]) {
    await page.addScriptTag({ path: require.resolve(`@xterm/${name}`) });
  }
  await page.addScriptTag({ path: path.join(dir, "display.js") });
  await page.evaluate(async mode => {
    const t = window.t = new Terminal({ cols: 48, rows: 20, allowProposedApi: true });
    t.open(document.body);
    if (mode === "canvas") t.loadAddon(new CanvasAddon.CanvasAddon());
    if (mode === "webgl") t.loadAddon(new WebglAddon.WebglAddon());
    window.warnings = [];
    window.display = new Plugin.DisplayHighlight(m => warnings.push(m));
    window.write = s => new Promise(resolve => t.write(s, resolve));
    window.frames = async () => {
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    };
    const cases = [
      ["1", { bold: true }], ["2", { dim: true }], ["3", { italic: true }],
      ["7", { inverse: true }], ["8", { invisible: true }],
      ["38;5;0;48;5;255", { foreground: true, foregroundColor: "0", background: true, backgroundColor: "255" }],
      ["38;2;10;150;255;48;2;70;20;40", {
        foreground: true, foregroundColor: "#0a96ff", background: true, backgroundColor: "#461428",
      }],
      ["1;2;3;7;4:3", { bold: true, dim: true, italic: true, inverse: true, underline: true, underlineStyle: "3" }],
    ];
    for (let i = 1; i <= 5; i++) {
      cases.push([`4:${i}`, { underline: true, underlineStyle: String(i) }]);
    }
    const prefix = Math.random().toString(36).slice(2, 9);
    const words = cases.map((_, i) => `${prefix}-${String(i).padStart(2, "0")}`);
    window.profile = { keywords: cases.map(([, style], i) => ({
      enabled: true, text: words[i], ...style,
    })) };
    // Mix scripted, regex and literal matches. Later overlapping styles must lose.
    Object.assign(profile.keywords[0], { isJS: true, text: `function highlight(){return "${words[0]}"}` });
    Object.assign(profile.keywords[1], { isRegExp: true, text: `(?<=:)${words[1]}(?=!)` });
    profile.keywords.push({ enabled: true, text: prefix, invisible: true });
    window.plain = words.map(w => `中e\u0301:${w}!`).join("\r\n");
    await write("\x1b[?25l" + cases.map(([sgr], i) =>
      `中e\u0301:\x1b[${sgr}m${words[i]}\x1b[0m!`).join("\r\n"));
    await frames();
  }, mode);
  const reference = await page.screenshot();
  await page.evaluate(async () => {
    await write("\x1b[H\x1b[2J" + plain);
    await frames();
  });
  const unstyled = await page.screenshot();
  assert.ok(!unstyled.equals(reference), `${mode}: missing baseline`);
  await page.evaluate(async () => {
    display.sync(t, profile);
    await frames();
  });
  assert.ok(reference.equals(await page.screenshot()), `${mode}: idle profile change`);
  await page.evaluate(async () => {
    await write("\x1b[H\x1b[2J\x1b[3J");
    for (const c of plain) {
      await write(c);
      if (c === "-" || c === "!") await new Promise(requestAnimationFrame);
    }
    await frames();
  });
  assert.ok(reference.equals(await page.screenshot()), `${mode}: split output`);
  const warnings = await page.evaluate(async () => {
    display.dispose();
    await frames();
    return window.warnings;
  });
  assert.deepEqual(errors.concat(warnings), []);
  assert.ok(unstyled.equals(await page.screenshot()), `${mode}: changed original`);
  await page.evaluate(async () => {
    t.resize(12, 4);
    await write("\x1b[H\x1b[2J\x1b[3J");
    await write("1234567890\x1b[1;3;4:2;38;5;9mwide\x1b[0m!");
    await frames();
  });
  const wrapped = await page.screenshot();
  await page.evaluate(async () => {
    await write("\x1b[H\x1b[2J");
    display.sync(t, { keywords: [{
      enabled: true, text: "wide(?=!)", isRegExp: true, bold: true, italic: true,
      foreground: true, foregroundColor: "9", underline: true, underlineStyle: "2",
    }] }, true);
    await write("1234567890wi");
    await frames();
    await write("de");
    await frames();
    await write("!");
    await frames();
  });
  assert.ok(wrapped.equals(await page.screenshot()), `${mode}: soft wrap with lookahead`);
  await page.evaluate(async () => {
    await write("\x1b[?1049hwide!");
    await frames();
    await write("\x1b[?1049");
    await write("l");
    await frames();
  });
  assert.ok(wrapped.equals(await page.screenshot()), `${mode}: screen switch`);
  await page.evaluate(async () => {
    await write("\r\nA\r\nB\r\nC\r\nD");
    await frames();
    t.scrollToTop();
    await frames();
  });
  const history = await page.screenshot();
  assert.equal(await page.evaluate(() => t.buffer.active.getLine(0).translateToString(true)), "1234567890wi");
  await page.evaluate(async () => {
    display.dispose();
    await frames();
  });
  assert.ok(!history.equals(await page.screenshot()), `${mode}: scrollback`);
  assert.deepEqual(errors.concat(await page.evaluate(() => window.warnings)), []);
  console.log(`${mode}: 13 native ANSI comparisons, split output and restore passed`);
  await page.close();
}

// Compare all style switch combinations to xterm's own SGR parser, including
// combinations where invisible or inverse could mask another bug in a screenshot.
async function checkAttributes(browser, dir) {
  const page = await browser.newPage();
  await page.addScriptTag({ path: require.resolve("@xterm/xterm") });
  await page.addScriptTag({ path: path.join(dir, "display.js") });
  const count = await page.evaluate(async () => {
    const switches = [
      ["bold", "1"], ["italic", "3"], ["dim", "2"], ["inverse", "7"], ["invisible", "8"],
      ["foreground", "38;5;103"], ["background", "48;2;41;42;43"],
    ];
    const keywords = [], native = [];
    for (let mask = 0; mask < 2 ** switches.length; mask++) {
      for (let underline = 0; underline <= 5; underline++) {
        const text = String.fromCharCode(0xe000 + keywords.length);
        const rule = { text, enabled: true, foregroundColor: "103", backgroundColor: "#292a2b" };
        const params = [];
        switches.forEach(([name, code], i) => {
          rule[name] = !!(mask & (1 << i));
          if (rule[name]) params.push(code);
        });
        if (underline) {
          rule.underline = true;
          rule.underlineStyle = String(underline);
          params.push(`4:${underline}`);
        }
        keywords.push(rule);
        native.push(`\x1b[0;${params.join(";")}m${text}`);
      }
    }
    const t = new Terminal({ cols: keywords.length, rows: 2, allowProposedApi: true });
    t.open(document.body);
    await new Promise(r => t.write(native.join("") + "\x1b[0m\r\n" + keywords.map(k => k.text).join(""), r));
    const renderer = t._core._renderService._renderer.value;
    let compared = 0;
    renderer.renderRows = () => {
      const lines = t._core.buffer.lines;
      for (let x = 0; x < keywords.length; x++) {
        const a = lines.get(0).loadCell(x, t.buffer.active.getNullCell());
        const b = lines.get(1).loadCell(x, t.buffer.active.getNullCell());
        if (a.fg !== b.fg || a.bg !== b.bg || a.extended.ext !== b.extended.ext) {
          throw Error(`Mismatch at ${x}: ${JSON.stringify(keywords[x])}`);
        }
        compared++;
      }
    };
    const h = new Plugin.DisplayHighlight(message => { throw Error(message); });
    h.sync(t, { keywords });
    renderer.renderRows(1, 1);
    t.dispose();
    return compared;
  });
  assert.equal(count, 768);
  await page.close();
  console.log(`${count} style combinations match native SGR attributes`);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "tabby-render-"));
  let browser;
  try {
    await build(dir);
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      args: ["--enable-unsafe-swiftshader", "--disable-background-networking"],
    });
    await checkAttributes(browser, dir);
    for (const mode of ["dom", "canvas", "webgl"]) await check(browser, dir, mode);
  } finally {
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
