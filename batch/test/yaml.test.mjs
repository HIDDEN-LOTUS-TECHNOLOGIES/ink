import assert from 'node:assert/strict';
import test from 'node:test';
import { parseYaml, YamlError } from '../yaml.js';

test('parses comments, quoted colons, and block mappings', () => {
  const doc = parseYaml(`
# leading comment
mode: separate-outputs  # trailing comment
note: "quoted: colon"
path: 'file: mango.avif'
`);
  assert.equal(doc.mode, 'separate-outputs');
  assert.equal(doc.note, 'quoted: colon');
  assert.equal(doc.path, 'file: mango.avif');
});

test('parses sequences at the same indent as the parent key', () => {
  const doc = parseYaml(`
inscriptions:
- file: mango.avif
  delegate: 6ac5cacb768794f4fd7a78bf00f2074891fce68bd65c4ff36e77177237aacacai0
- file: tulip.png
`);
  assert.equal(doc.inscriptions.length, 2);
  assert.equal(doc.inscriptions[0].file, 'mango.avif');
  assert.equal(doc.inscriptions[1].file, 'tulip.png');
});

test('handles folded multiline strings from the handbook example', () => {
  const doc = parseYaml(`
metadata:
  description: >
    Lorem ipsum dolor sit amet,
    consectetur adipiscing elit.
`);
  assert.equal(doc.metadata.description, 'Lorem ipsum dolor sit amet, consectetur adipiscing elit.\n');
});

test('handles literal multiline strings', () => {
  const doc = parseYaml(`
note: |
  line one
  line two
`);
  assert.equal(doc.note, 'line one\nline two\n');
});

test('rejects flow collections with a line number', () => {
  assert.throws(() => parseYaml('inscriptions: []\n'), (error) => {
    assert.ok(error instanceof YamlError);
    assert.equal(error.line, 1);
    assert.match(error.message, /Line 1:/);
    return true;
  });
});

test('rejects anchors with a line number', () => {
  assert.throws(() => parseYaml('mode: separate-outputs\nparents: &ids\n- a\n'), (error) => {
    assert.equal(error.line, 2);
    return true;
  });
});

test('rejects tabs used as indentation', () => {
  assert.throws(() => parseYaml('mode: separate-outputs\n\tpostage: 1\n'), (error) => {
    assert.match(error.message, /Line 2: Tabs/);
    return true;
  });
});

test('rejects an unterminated quoted string with a line number', () => {
  assert.throws(() => parseYaml('title: "Delicious\n'), (error) => {
    assert.equal(error.line, 1);
    assert.match(error.message, /Unterminated quoted string/);
    return true;
  });
});

test('rejects duplicate keys', () => {
  assert.throws(() => parseYaml('mode: separate-outputs\nmode: same-sat\n'), (error) => {
    assert.match(error.message, /Duplicate key "mode"/);
    return true;
  });
});
