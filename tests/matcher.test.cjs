const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const ts = require("typescript");

function load(name, dependencies = {}) {
  const source = readFileSync(require.resolve(`../src/${name}.ts`), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      esModuleInterop: true, experimentalDecorators: true,
    },
  });
  const exports = {};
  new Function("exports", "require", outputText)(exports, id => dependencies[id] ?? require(id));
  return exports;
}

const matcher = load("highlight-matcher");
const rule = (text, options) => ({ enabled: true, text, ...options });
const js = (expr, options) => rule(`function highlight(input) { return ${expr}; }`, { isJS: true, ...options });
const group = matchGroup => ({ isRegExp: true, isMatchGroup: true, matchGroup });
const match = (...keywords) => matcher.createMatcher({ keywords }, assert.fail);

test("字面量转义、大小写和禁用规则；结果按配置顺序保留重叠", () => {
  const first = rule("A.", { isCaseSensitive: true });
  const second = rule("a.", { bold: true });
  const disabled = rule("throw Error()", { isJS: true, enabled: false });
  assert.deepEqual(match(disabled, first, second)("ab a. A."), [
    { start: 6, end: 8, keyword: first },
    { start: 3, end: 5, keyword: second },
    { start: 6, end: 8, keyword: second },
  ]);
});

test("序号和命名组跳过缺失组、空命中，重复匹配不会串行", () => {
  const a = rule("(中)?文", group("1"));
  const b = rule("文(?<tail>😀)", group("tail"));
  const run = match(a, b, rule("^", { isRegExp: true }), rule("(文)", group("2")));
  assert.deepEqual(run("文中文😀"), [
    { start: 1, end: 2, keyword: a }, { start: 3, end: 5, keyword: b },
  ]);
  assert.deepEqual(run("中文"), [{ start: 0, end: 1, keyword: a }]);
});

test("JS 注入 lodash；字符串沿用规则选项，RegExp 保留自身标志并支持捕获组", () => {
  const a = js("_.toUpper(input.slice(0, 2))", { isCaseSensitive: true });
  const b = js("'a(\\\\.)'", group("1"));
  const c = js("/(?<letter>a)\\./i", group("letter"));
  assert.deepEqual(match(a, b, c)("a. A. ax"), [
    { start: 3, end: 5, keyword: a },
    { start: 1, end: 2, keyword: b }, { start: 4, end: 5, keyword: b },
    { start: 0, end: 1, keyword: c }, { start: 3, end: 4, keyword: c },
  ]);
});

test("JS 数字和闭区间混合数组按 UTF-16 转为半开区间", () => {
  const keyword = js("[0, [1, 2], input.length - 1]");
  assert.deepEqual(match(keyword, js("null"), js("[]"))("中😀文"), [
    { start: 0, end: 1, keyword }, { start: 1, end: 3, keyword }, { start: 3, end: 4, keyword },
  ]);
});

test("编译、执行或返回值错误仅丢弃当前规则，不留下部分命中", () => {
  const errors = [];
  const bad = [
    rule("[", { isRegExp: true }), rule("(", { isJS: true }), js("missing()"),
    js("'['", { isRegExp: true }), js("{}"), js("[0, null]"), js("[0, [1]]"),
    js("[0, -1]"), js("[0, 0.5]"), js("[0, [1, 0]]"), js("[0, [0, 2]]"),
  ];
  const a = rule("a"), b = rule("b");
  const run = matcher.createMatcher({ keywords: [a, ...bad, b] }, message => errors.push(message));
  assert.deepEqual(run("ab"), [{ start: 0, end: 1, keyword: a }, { start: 1, end: 2, keyword: b }]);
  assert.equal(errors.length, bad.length);
});

test("ANSI 回退保留控制序列，首条命中整组优先，无样式不重置原色", () => {
  const Middleware = load("highlight.middleware", {
    "./highlight-matcher": matcher,
    "./display-highlight": { DisplayHighlight: class { sync() { return false; } } },
    "tabby-terminal": { SessionMiddleware: class { feedFromSession(data) { this.output = data.toString(); } } },
    "utils-decorators": { debounce: () => () => {} },
    "tabby-core": {}, "@angular/core": {}, "ngx-toastr": {},
  }).default;
  const mw = Object.create(Middleware.prototype);
  mw.display = { sync: () => false };
  mw.enterReplacer = "\r\n";
  mw.config = { store: { highlightPlugin: { advanced: {} } } };
  mw.tab = { highlightProfile: { keywords: [
    rule("A"), js("[input.indexOf('😀')]", { italic: true }),
    rule(".", { isRegExp: true, bold: true, underline: true, underlineStyle: "3" }),
  ] } };
  const prefix = "\x1b]0;Title\x07\x1b[31m";
  mw.feedFromSession(Buffer.from(`${prefix}A😀B\x1b[0m`));
  assert.equal(mw.output, `${prefix}A\x1b[3m😀\x1b[23m\x1b[1;4:3mB\x1b[22;24m\x1b[0m`);
});
