import assert from 'node:assert/strict';
import test from 'node:test';

import { parseYaml } from '../dist/format/yaml.js';

test('parses a nested song with BOM, CRLF, and quoted sharp notes', () => {
  const lf = [
    '# original example',
    'version: 1',
    'patterns:',
    '  phrase:',
    '    tracks:',
    '      lead:',
    '        - "0 C#4 4 0.8" # preserve the sharp',
    '        - row: 4',
    '          notes: "D4, F4 # readable text"',
    '          effects:',
    '            slide:',
    '              cents: -100',
    '              rows: 4',
    'looping: false',
  ].join('\n');
  const result = parseYaml(`\uFEFF${lf.replaceAll('\n', '\r\n')}`, 'song.yaml');
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, parseYaml(lf).value);
  assert.equal(result.value.version, 1);
  assert.equal(result.value.looping, false);
  const [compact, structured] = result.value.patterns.phrase.tracks.lead;
  assert.equal(compact, '0 C#4 4 0.8');
  assert.equal(structured.notes, 'D4, F4 # readable text');
  assert.equal(structured.effects.slide.cents, -100);
  assert.deepEqual(result.locations.get('patterns.phrase.tracks.lead[1].notes'), { line: 9, column: 18 });
});

test('parses root lists and nested collections with explicit dashes', () => {
  const result = parseYaml([
    '-',
    '  file: instruments/lead.yaml',
    '  enabled: true',
    '  label: "an escaped \\"quote\\" # stays" # discarded',
    '-',
    '  - -0.5',
    '  - 0',
  ].join('\n'));
  assert.equal(result.ok, true);
  assert.equal(Object.getPrototypeOf(result.value[0]), null);
  assert.equal(result.value[0].file, 'instruments/lead.yaml');
  assert.equal(result.value[0].enabled, true);
  assert.equal(result.value[0].label, 'an escaped "quote" # stays');
  assert.deepEqual(result.value[1], [-0.5, 0]);
});

test('points duplicate keys to their second definition', () => {
  const result = parseYaml('maps:\n  lead: 1\n  lead: 2', 'duplicate.yaml');
  assert.equal(result.ok, false);
  assert.deepEqual(result.diagnostics[0], {
    severity: 'error', code: 'YAML_DUPLICATE_KEY', file: 'duplicate.yaml',
    line: 3, column: 3, path: 'maps.lead', message: 'Duplicate key "lead".',
  });
});

test('rejects unsupported syntax at its source line', () => {
  const invalidSources = [
    'name: &anchor text', 'name: *anchor', 'name: !tag text', 'name: {one: 2}', 'name: []',
    "name: 'single quotes'", 'name: |', 'name: "truncated', 'name: "valid"#missing whitespace',
    'name: null', 'name: 0x5e', 'name: 0o23', 'name: 1E3', 'name: 2026-03-19', 'name: .inf',
    '<<: anchor', 'constructor: false', 'prototype: x', '__proto__: y',
    ' name: odd indent', '\tname: tab', '---', 'name: 9007199254740993',
  ];
  for (const source of invalidSources) {
    const result = parseYaml(`# comment\n${source}`, 'invalid.yaml');
    assert.equal(result.ok, false, source);
    assert.equal(result.diagnostics[0].file, 'invalid.yaml', source);
    assert.equal(result.diagnostics[0].line, 2, source);
    assert.ok(result.diagnostics[0].column >= 1, source);
  }
});

test('rejects dangling and mixed entries and skipped indentation', () => {
  for (const source of ['field:', '-', 'key: one\n- two', '- one\nkey: two', 'key:\n    child: two', 'key: x\n  child: two']) {
    assert.equal(parseYaml(source).ok, false, source);
  }
});

test('bounds source size in UTF-8 bytes and nesting in levels', () => {
  const oversized = parseYaml(`title: "${'é'.repeat(131072)}"`);
  assert.equal(oversized.ok, false);
  assert.equal(oversized.diagnostics[0].code, 'YAML_SOURCE_LIMIT');

  const nested = (level) => Array.from({ length: level + 1 }, (_, index) =>
    `${'  '.repeat(index)}key:${index === level ? ' value' : ''}`).join('\n');
  assert.equal(parseYaml(nested(16)).ok, true);
  const tooDeep = parseYaml(nested(17));
  assert.equal(tooDeep.ok, false);
  assert.equal(tooDeep.diagnostics[0].code, 'YAML_DEPTH_LIMIT');
  assert.equal(tooDeep.diagnostics[0].line, 18);
});

test('rejects decimals whose rounding would hide an out-of-range value', () => {
  for (const scalar of ['1.0000000000000001', '0.0099999999999999999']) {
    const result = parseYaml(`value: ${scalar}`);
    assert.equal(result.ok, false, scalar);
    assert.equal(result.diagnostics[0].code, 'YAML_NUMBER_RANGE');
  }
  const normal = parseYaml('value: 00.00000001000');
  assert.equal(normal.ok, true);
  assert.equal(normal.value.value, 1e-8);
});
