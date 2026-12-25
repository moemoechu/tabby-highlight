const assert = require("node:assert/strict");
const test = require("node:test");
const { keywords } = require("../example_profiles/highlight_linux.json");

function matches(line) {
  return keywords.flatMap((rule) => {
    const flags = rule.isCaseSensitive ? "gd" : "gid";
    return Array.from(line.matchAll(new RegExp(rule.text, flags)), ({ 0: text, index }) => ({
      text,
      index,
      color: rule.foregroundColor,
    }));
  });
}

function firstMatchAt(line, index) {
  return matches(line).find((match) => index >= match.index && index < match.index + match.text.length);
}

test("matches log levels beside punctuation and includes numeric error codes", () => {
  const line = "[ERROR(21)] WARN(+7): info; DEBUG, pending; ok.";
  assert.deepEqual(matches(line).map(({ text, color }) => [text, color]), [
    ["ERROR(21)", "#ff6060"],
    ["WARN(+7)", "#ffd34f"],
    ["pending", "#ffb86c"],
    ["ok", "#18ed93"],
    ["info", "#54ccef"],
    ["DEBUG", "#a9a9b3"],
  ]);
  assert.deepEqual(matches("terror errors_total warningCount info_log backup"), []);
});

test("gives status phrases precedence over overlapping words", () => {
  const states = [
    ["0 errors", "errors", "#18ed93"],
    ["no warnings", "warnings", "#18ed93"],
    ["not connected", "connected", "#ff6060"],
    ["not ready", "ready", "#ffb86c"],
  ];
  for (const [line, word, color] of states) {
    assert.deepEqual(firstMatchAt(line, line.indexOf(word)), { text: line, index: 0, color });
  }
});

test("matches shell variables and valid addresses without consuming punctuation", () => {
  const line = "${HOST} $port [123] from 192.0.2.42:22. Peer 198.51.100.7. MAC: 00:11:22:33:44:55";
  assert.deepEqual(matches(line).map(({ text }) => text).sort(), [
    "$port", "${HOST}", "00:11:22:33:44:55", "192.0.2.42", "198.51.100.7", "[123]",
  ]);
  assert.deepEqual(matches("256.0.2.42 999.192.0.2.42 192.0.2.42.999 00:11-22:33:44:55"), []);
});
