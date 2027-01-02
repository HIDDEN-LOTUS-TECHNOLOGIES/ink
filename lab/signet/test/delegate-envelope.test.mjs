import assert from 'node:assert/strict';
import test from 'node:test';
import * as ordinals from 'micro-ordinals';
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { encodeCbor } from '../../../kit/cbor.js';
import { delegateTag11Hex } from '../../../kit/delegateInscription.js';
import {
  buildEnvelope, createKey, planFromRecovery, preparePlan, recoveryFile, textBody,
} from '../src/inscribe.js';
import { parseMetadataJson } from '../src/metadata.js';

const DEST = 'tb1pearq2jvuq9kzfdmrt59drxzxh0mtmz60wt26kndm6aw39zcdvjuq8xhjpd';
const DOCS_ID = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1fi0';
const DOCS_JSON = '{"foo":"bar","baz":[null,true,false,0]}';

function scriptHex(env) {
  return hex.encode(env.leaf.script);
}

test('Tag 11 only envelope carries the docs delegate encoding and may omit the body', () => {
  const reveal = createKey();
  const env = buildEnvelope({
    body: new Uint8Array(),
    contentType: '',
    revealPriv: reveal.priv,
    delegate: DOCS_ID,
  });
  const hexScript = scriptHex(env);
  const tag11 = delegateTag11Hex(DOCS_ID);
  assert.equal(tag11, '1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100');
  assert.equal(hexScript.includes(`010b20${tag11}`), true);
  assert.equal(hexScript.includes('0105'), false);
  const parsed = ordinals.parseInscriptions(btc.Script.decode(env.leaf.script), true);
  assert.equal(parsed[0].tags.delegate, DOCS_ID);
  assert.equal(parsed[0].body.length, 0);
  assert.equal(env.delegate, DOCS_ID);
});

test('Tag 11 plus Tag 5 envelope carries both fields', () => {
  const reveal = createKey();
  const metadata = parseMetadataJson(DOCS_JSON);
  const env = buildEnvelope({
    body: textBody('hi'),
    contentType: 'text/plain;charset=utf-8',
    revealPriv: reveal.priv,
    metadata: metadata.bytes,
    delegate: DOCS_ID,
  });
  const hexScript = scriptHex(env);
  const tag11 = delegateTag11Hex(DOCS_ID);
  const cbor = hex.encode(encodeCbor(JSON.parse(DOCS_JSON)));
  assert.equal(hexScript.includes(`010b20${tag11}`), true);
  assert.equal(hexScript.includes(`0512${cbor}`) || hexScript.includes(`0105${(cbor.length / 2).toString(16).padStart(2, '0')}${cbor}`), true);
  const parsed = ordinals.parseInscriptions(btc.Script.decode(env.leaf.script), true);
  assert.equal(parsed[0].tags.delegate, DOCS_ID);
  assert.deepEqual(parsed[0].tags.metadata, { foo: 'bar', baz: [null, true, false, 0] });
});

test('empty delegate leaves envelope bytes unchanged', () => {
  const reveal = createKey();
  const body = textBody('same bytes');
  const base = {
    body,
    contentType: 'text/plain;charset=utf-8',
    revealPriv: reveal.priv,
  };
  const without = buildEnvelope(base);
  const empty = buildEnvelope({ ...base, delegate: '' });
  const omitted = buildEnvelope({ ...base, delegate: undefined });
  assert.equal(scriptHex(empty), scriptHex(without));
  assert.equal(scriptHex(omitted), scriptHex(without));
  assert.equal(scriptHex(without).includes('010b'), false);
  const parsed = ordinals.parseInscriptions(btc.Script.decode(without.leaf.script), true);
  assert.equal(parsed[0].tags.delegate, undefined);
});

test('preparePlan review data includes the delegate and recovery round-trips it', () => {
  const funding = createKey();
  const reveal = createKey();
  const plan = preparePlan({
    body: new Uint8Array(),
    contentType: '',
    revealPriv: reveal.priv,
    dest: funding.address,
    feeRate: 1,
    delegate: DOCS_ID,
  });
  assert.equal(plan.delegate, DOCS_ID);
  const file = recoveryFile(plan, funding);
  assert.equal(file.delegateId, DOCS_ID);
  const restored = planFromRecovery(file);
  assert.equal(restored.plan.delegate, DOCS_ID);
  assert.equal(hex.encode(restored.plan.revealScript), hex.encode(plan.revealScript));
});

test('empty body without a delegate is still refused', () => {
  const reveal = createKey();
  assert.throws(
    () => buildEnvelope({
      body: new Uint8Array(),
      contentType: 'text/plain',
      revealPriv: reveal.priv,
    }),
    /empty/,
  );
});

test('prepare still refuses mainnet destinations when a delegate is set', () => {
  const reveal = createKey();
  assert.throws(
    () => preparePlan({
      body: new Uint8Array(),
      contentType: '',
      revealPriv: reveal.priv,
      dest: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
      feeRate: 1,
      delegate: DOCS_ID,
    }),
    /[Mm]ainnet/,
  );
  assert.equal(DEST.startsWith('tb1'), true);
});
