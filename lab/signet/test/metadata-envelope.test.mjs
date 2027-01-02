import assert from 'node:assert/strict';
import test from 'node:test';
import * as ordinals from 'micro-ordinals';
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { encodeCbor, toHex } from '../../../kit/cbor.js';
import { readFileSync } from 'node:fs';
import {
  buildEnvelope, buildReveal, createKey, inspectReveal, inscribeContentTypeForFile,
  planFromRecovery, preparePlan, recoveryFile, textBody,
} from '../src/inscribe.js';
import { parseMetadataHex, parseMetadataInput, parseMetadataJson } from '../src/metadata.js';

const DEST = 'tb1pearq2jvuq9kzfdmrt59drxzxh0mtmz60wt26kndm6aw39zcdvjuq8xhjpd';
const DOCS_JSON = '{"foo":"bar","baz":[null,true,false,0]}';
const DOCS_CBOR = 'a263666f6f636261726362617a84f6f5f400';

function scriptHasTag5(script, cborHex) {
  const needle = `0512${cborHex}`;
  return hex.encode(script).includes(needle);
}

test('docs JSON encodes to the Tag 5 CBOR example and the envelope carries it', () => {
  const encoded = parseMetadataJson(DOCS_JSON);
  assert.equal(encoded.hex, DOCS_CBOR);
  assert.equal(toHex(encodeCbor(JSON.parse(DOCS_JSON))), DOCS_CBOR);
  const reveal = createKey();
  const env = buildEnvelope({
    body: textBody('hi'),
    contentType: 'text/plain;charset=utf-8',
    revealPriv: reveal.priv,
    metadata: encoded.bytes,
  });
  assert.equal(scriptHasTag5(env.leaf.script, DOCS_CBOR), true);
  const parsed = ordinals.parseInscriptions(btc.Script.decode(env.leaf.script), true);
  assert.deepEqual(parsed[0].tags.metadata, { foo: 'bar', baz: [null, true, false, 0] });
});

test('metadata over 520 bytes uses repeated tag 5 pushes and parsing joins them', () => {
  const value = { blob: 'x'.repeat(600) };
  const encoded = parseMetadataInput(JSON.stringify(value));
  assert.ok(encoded.byteLength > 520);
  assert.equal(encoded.chunkCount, 2);
  const reveal = createKey();
  const plan = preparePlan({
    body: textBody('chunked'),
    contentType: 'text/plain;charset=utf-8',
    revealPriv: reveal.priv,
    dest: DEST,
    feeRate: 1,
    metadata: encoded.bytes,
  });
  const scriptHex = hex.encode(plan.revealScript);
  const pushes = scriptHex.split('0105').length - 1;
  assert.equal(pushes, 2);
  const parsed = ordinals.parseInscriptions(btc.Script.decode(plan.revealScript), true);
  assert.equal(parsed[0].tags.metadata.blob, value.blob);
});

test('recovery file round-trips metadata and an old file without metadata still loads', () => {
  const funding = createKey();
  const reveal = createKey();
  const metadata = parseMetadataHex(DOCS_CBOR);
  const plan = preparePlan({
    body: textBody('recover me'),
    contentType: 'text/plain;charset=utf-8',
    revealPriv: reveal.priv,
    dest: funding.address,
    feeRate: 2,
    metadata: metadata.bytes,
  });
  const file = recoveryFile(plan, funding);
  assert.equal(file.metadataHex, DOCS_CBOR);
  const restored = planFromRecovery(file);
  assert.equal(hex.encode(restored.plan.metadata), DOCS_CBOR);
  assert.equal(restored.plan.commitAddress, plan.commitAddress);

  const oldPlan = preparePlan({
    body: textBody('old file'),
    contentType: 'text/plain',
    revealPriv: reveal.priv,
    dest: funding.address,
    feeRate: 2,
  });
  const oldFile = recoveryFile(oldPlan, funding);
  delete oldFile.metadataHex;
  const oldRestored = planFromRecovery(oldFile);
  assert.equal(oldRestored.plan.metadata, null);
  assert.equal(oldRestored.plan.commitAddress, oldPlan.commitAddress);
});

test('reveal witness Tag 5 metadata round-trips through parseInscriptions', () => {
  const funding = createKey();
  const reveal = createKey();
  const metadata = parseMetadataJson(DOCS_JSON);
  const plan = preparePlan({
    body: textBody('witness'),
    contentType: 'text/plain;charset=utf-8',
    revealPriv: reveal.priv,
    dest: funding.address,
    feeRate: 1,
    metadata: metadata.bytes,
  });
  const built = buildReveal({
    plan,
    commitTxid: '11'.repeat(32),
    commitValue: plan.commitValue,
  });
  const info = inspectReveal(built);
  assert.deepEqual(info.fromScript[0].tags.metadata, { foo: 'bar', baz: [null, true, false, 0] });
});

test('.txt files inscribe as text/plain;charset=utf-8', () => {
  assert.equal(inscribeContentTypeForFile('note.txt', ''), 'text/plain;charset=utf-8');
  assert.equal(inscribeContentTypeForFile('note.txt', 'text/plain'), 'text/plain;charset=utf-8');
  assert.equal(inscribeContentTypeForFile('NOTE.TXT', 'text/plain'), 'text/plain;charset=utf-8');
});

test('prepare and build do not write the reveal key to Storage', () => {
  const writes = [];
  const spy = {
    getItem() { return null; },
    setItem(key, value) { writes.push(['set', key, String(value)]); },
    removeItem(key) { writes.push(['remove', key]); },
    clear() { writes.push(['clear']); },
  };
  const originalLocal = globalThis.localStorage;
  const originalSession = globalThis.sessionStorage;
  globalThis.localStorage = spy;
  globalThis.sessionStorage = spy;
  try {
    const funding = createKey();
    const reveal = createKey();
    const metadata = parseMetadataJson(DOCS_JSON);
    const plan = preparePlan({
      body: textBody('no store'),
      contentType: 'text/plain;charset=utf-8',
      revealPriv: reveal.priv,
      dest: funding.address,
      feeRate: 1,
      metadata: metadata.bytes,
    });
    const file = recoveryFile(plan);
    buildReveal({
      plan,
      commitTxid: '22'.repeat(32),
      commitValue: plan.commitValue,
    });
    assert.equal(writes.length, 0);
    assert.equal(file.keyHex, reveal.hex);
    const dumped = JSON.stringify(writes);
    assert.equal(dumped.includes(reveal.hex), false);
  } finally {
    globalThis.localStorage = originalLocal;
    globalThis.sessionStorage = originalSession;
  }
});

test('ui.js keeps the reveal key out of browser storage', () => {
  const src = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  assert.match(src, /let revealKey = null/);
  assert.match(src, /localStorage\.setItem\(STORE, key\.hex\)/);
  assert.match(src, /localStorage\.setItem\(STORE, funding\.hex\)/);
  assert.doesNotMatch(src, /localStorage\.setItem\([^)]*reveal/);
  assert.doesNotMatch(src, /sessionStorage/);
  assert.doesNotMatch(src, /indexedDB/i);
  assert.doesNotMatch(src, /revealKey\.hex/);
});

test('JSON map key order is preserved and integers stay integers', () => {
  const encoded = parseMetadataJson('{"b":1,"a":2}');
  assert.equal(encoded.hex, toHex(encodeCbor({ b: 1, a: 2 })));
  assert.equal(encoded.hex.startsWith('a2'), true);
  const decoded = encoded.value;
  assert.equal(decoded.b, 1);
  assert.equal(Number.isInteger(decoded.b), true);
});
