const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const ts = require("typescript");

class SessionMiddleware {
  output = [];
  feedFromSession(data) { this.output.push(Buffer.from(data)); }
  close() { this.closed = true; }
}

const decorator = () => () => {};
const mocks = {
  "@angular/core": { Injectable: decorator },
  "utils-decorators": { debounce: decorator },
  "tabby-terminal": { SessionMiddleware },
  color: { default: require("color") },
  lodash: { default: require("lodash") },
  uuid: { NIL: "disabled" },
  "tabby-core": { LogService: "log", ConfigService: "config" },
};

function load(name) {
  const source = readFileSync(require.resolve(`../src/${name}.ts`), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      experimentalDecorators: true,
    },
  });
  const exports = {};
  new Function("exports", "require", outputText)(exports, id => mocks[id] ?? {});
  return exports;
}

mocks["./cell-style"] = load("cell-style");
mocks["./highlight-matcher"] = load("highlight-matcher");
mocks["./display-highlight"] = load("display-highlight");
const Middleware = load("highlight.middleware").default;
const { HighlightService } = load("highlight.service");
const log = { create: () => ({ info() {}, warn() {} }) };
const config = { store: { highlightPlugin: { advanced: {} } }, ready$: { subscribe() {} } };

const keyword = { enabled: true, text: "X", foreground: true, foregroundColor: "6" };
function setup(keywords = [keyword]) {
  const raw = {
    cells: [],
    clone() { return { ...this, cells: [] }; },
    loadCell: () => ({ fg: 0, bg: 0 }),
    setCell(x, cell) { this.cells[x] = cell; },
  };
  const screen = {
    type: "normal", baseY: 0, cursorY: 0, viewportY: 0, length: 1, text: "",
    getNullCell: () => ({}),
    getLine: row => row === 0 ? {
      translateToString: () => screen.text,
      getCell: x => ({ getWidth: () => 1, getChars: () => screen.text[x] }),
    } : undefined,
  };
  const lines = { get: () => raw };
  const renderRows = () => { xterm.painted = lines.get(0).cells; };
  const service = {
    _renderer: { value: { renderRows } },
    setRenderer(renderer) { this._renderer.value = renderer; },
  };
  const xterm = {
    cols: 80, rows: 1, renderRows, buffer: { active: screen },
    _core: { buffer: { lines }, _renderService: service },
    refresh() { service._renderer.value.renderRows(0, 0); },
  };
  const tab = {
    frontend: { xterm },
    highlightProfile: { keywords },
  };
  return new Middleware({ get: key => ({ log, config })[key] }, tab);
}

test("显示层高亮时每块立即原样转发，包括跨块 UTF-8 和控制序列", () => {
  const mw = setup();
  const bytes = Buffer.from("X中\x1b[0m");
  const chunks = [bytes.subarray(0, 2), bytes.subarray(2, 6), bytes.subarray(6)];
  for (const [i, chunk] of chunks.entries()) {
    mw.feedFromSession(Buffer.from(chunk));
    assert.deepEqual(mw.output, chunks.slice(0, i + 1));
  }
});

test("混合配置不注入 ANSI，重叠区只应用首条规则", () => {
  const mw = setup([{ enabled: true, text: "X", bold: true }, keyword]);
  const t = mw.tab.frontend.xterm;
  t.buffer.active.text = "X";
  mw.feedFromSession(Buffer.from("X"));
  assert.deepEqual(mw.output, [Buffer.from("X")]);
  assert.equal(t.painted[0].fg, 0x8000000);
  assert.deepEqual(t._core.buffer.lines.get(0).cells, []);
});

test("JS 指向组合音标时仍以整个字符为单位按规则顺序选样式，重复绘制不重跑脚本", () => {
  const { tab } = setup([
    { enabled: true, isJS: true, text: "let n=0; function highlight(){return ++n===1?[1]:[]}", italic: true },
    { enabled: true, text: "e", bold: true },
  ]);
  const t = tab.frontend.xterm;
  t.buffer.active.getLine = row => row === 0 ? {
    translateToString: () => "e\u0301",
    getCell: () => ({ getChars: () => "e\u0301", getWidth: () => 1 }),
  } : undefined;
  tab.refreshHighlight();
  t.refresh();
  assert.deepEqual(t.painted[0], { fg: 0, bg: 0x4000000 });
});

test("内部接口失效只告警一次，恢复原渲染器，后续数据仍可显示", () => {
  const mw = setup();
  const t = mw.tab.frontend.xterm;
  let warnings = 0;
  mw.logger.warn = () => warnings++;
  t.buffer.active.text = "X";
  t._core.buffer.lines.get(0).clone = () => { throw Error("incompatible renderer"); };
  for (let i = 0; i < 2; i++) mw.feedFromSession(Buffer.from("X"));
  assert.equal(warnings, 1);
  assert.equal(t._core._renderService._renderer.value.renderRows, t.renderRows);
  assert.equal(mw.output.length, 2);
});

test("缺少渲染接口时使用原有 ANSI 颜色", () => {
  const mw = setup();
  delete mw.tab.frontend.xterm._core;
  mw.feedFromSession(Buffer.from("X"));
  assert.deepEqual(mw.output, [Buffer.from("\x1b[38;5;6mX\x1b[39m")]);
});

test("跨包捕获组补色，优先规则生效，覆盖后清除", () => {
  const mw = setup([
    { ...keyword, text: "MSG:(?<level>INFO)", isRegExp: true, isMatchGroup: true, matchGroup: "level" },
    { ...keyword, text: "INFO", foregroundColor: "#ff0000" },
  ]);
  const t = mw.tab.frontend.xterm;
  for (const part of ["[MSG:IN", "FO"]) {
    mw.feedFromSession(Buffer.from(part));
    t.buffer.active.text += mw.output.at(-1).toString();
    t.refresh();
    assert.equal(t.painted.filter(Boolean).length, part === "FO" ? 4 : 0);
  }
  assert.equal(t.painted[5].fg, 0x2000006);
  t.buffer.active.text = "Password:";
  t.refresh();
  assert.equal(t.painted.length, 0);
});

test("显示层高亮时仍执行替换", () => {
  const mw = setup();
  mw.tab.replaceProfile = { patterns: [{ enabled: true, search: "old", replace: "X" }] };
  mw.feedFromSession(Buffer.from("old"));
  assert.deepEqual(mw.output, [Buffer.from("X")]);
});

test("高亮和替换同时关闭时先清空旧配置再通知刷新", () => {
  const service = new HighlightService(config, log);
  const { tab } = setup();
  const t = tab.frontend.xterm;
  t.buffer.active.text = "X";
  tab.replaceProfile = { patterns: [] };
  tab.refreshHighlight();
  assert.equal(t.painted.length, 1);
  service.injectHighlightToTab(tab);
  assert.equal(tab.highlightProfile, undefined);
  assert.equal(tab.replaceProfile, undefined);
  assert.equal(t.painted.length, 0);
});

test("关闭时释放显示层、移除刷新回调并关闭中间件", () => {
  const mw = setup();
  mw.feedFromSession(Buffer.from("X"));
  assert.equal(typeof mw.tab.refreshHighlight, "function");
  mw.close();
  const t = mw.tab.frontend.xterm;
  assert.equal(t._core._renderService._renderer.value.renderRows, t.renderRows);
  assert.equal(mw.tab.refreshHighlight, undefined);
  assert.equal(mw.closed, true);
});

test("同对象更新、切屏、重建渲染器和标签隔离", () => {
  const a = setup([{ ...keyword }]).tab;
  const b = setup().tab;
  for (const tab of [a, b]) {
    tab.frontend.xterm.buffer.active.text = "X";
    tab.refreshHighlight();
  }
  const t = a.frontend.xterm;
  const svc = new HighlightService(config, log);
  Object.assign(a.highlightProfile, { keywords: [{ ...keyword, foregroundColor: "3" }] });
  svc.injectProfilesToTab(a, a.highlightProfile);
  assert.equal(t.painted[0].fg, 0x2000003);
  assert.equal(b.frontend.xterm.painted[0].fg, 0x2000006);
  t.buffer.active.type = "alternate";
  t._core._renderService.setRenderer({ renderRows: t.renderRows });
  t.refresh();
  assert.equal(t.painted[0].fg, 0x2000003);
  config.store.highlightPlugin.highlightAlternateDisable = true;
  try {
    a.refreshHighlight();
    assert.equal(t.painted.length, 0);
    t.buffer.active.type = "normal";
    t.refresh();
    assert.equal(t.painted[0].fg, 0x2000003);
  } finally {
    delete config.store.highlightPlugin.highlightAlternateDisable;
  }
});

test("渲染器抛错也恢复原行读取函数，原异常向上传递", () => {
  const { tab } = setup();
  const t = tab.frontend.xterm;
  const get = t._core.buffer.lines.get;
  tab.refreshHighlight();
  t._core._renderService.setRenderer({ renderRows() { throw Error("GPU lost"); } });
  assert.throws(() => t.refresh(), /GPU lost/);
  assert.equal(t._core.buffer.lines.get, get);
});

test("会话、分组、类型、全局优先级以及显式禁用", () => {
  const c = {
    highlightEnabled: true, highlightGlobalEnabled: true, highlightCurrentProfile: "global",
    highlightProfiles: ["global", "type", "group", "session"].map(id => ({ id, keywords: [] })),
    highlightPerSessionEnabled: true, highlightPerSessionProfileMap: [{ sessionId: "s", profileId: "session" }],
    highlightPerSessionGroupEnabled: true, highlightPerSessionGroupProfileMap: [{ groupId: "g", profileId: "group" }],
    highlightPerSessionTypeEnabled: true, highlightPerSessionTypeProfileMap: [{ typeId: "t", profileId: "type" }],
  };
  const service = new HighlightService({ ...config, store: { highlightPlugin: c } }, log);
  const tab = { profile: { id: "s", group: "g", type: "t" } };
  for (const [key, expected] of [["Session", "session"], ["SessionGroup", "group"], ["SessionType", "type"], ["Global", "global"]]) {
    service.injectHighlightToTab(tab);
    assert.equal(tab.highlightProfile.id, expected);
    if (key !== "Global") c[`highlightPer${key}Enabled`] = false;
  }
  c.highlightPerSessionEnabled = true;
  c.highlightPerSessionProfileMap[0].profileId = "disabled";
  service.injectHighlightToTab(tab);
  assert.equal(tab.highlightProfile.id, "disabled");
});
