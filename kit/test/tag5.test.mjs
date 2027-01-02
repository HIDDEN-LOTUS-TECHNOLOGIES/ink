import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { decodeCbor } from '../../lookup/cbor.js';
import {
  buildTag5,
  encodeCbor,
  encodeKitTag5,
  encodeKitTag5Choice,
  kitTag5Metadata,
  kitTag5Name,
  kitTag5OnChainMap,
  tag5Chunks,
  toHex,
} from '../cbor.js';
import { renderTag5Value, validateTag5 } from '../tag5Validator.js';

const DATA_FILES = ['opium', 'fun', 'boardinals', 'fosterz', 'ordies', 'orphanz'];

function load(name) {
  return JSON.parse(readFileSync(new URL(`../../data/${name}.json`, import.meta.url), 'utf8'));
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function pushData(bytes) {
  const n = bytes.length;
  if (n < 76) return Uint8Array.of(n, ...bytes);
  if (n <= 255) return Uint8Array.of(0x4c, n, ...bytes);
  const out = new Uint8Array(3 + n);
  out[0] = 0x4d;
  out[1] = n & 0xff;
  out[2] = n >> 8;
  out.set(bytes, 3);
  return out;
}

function concat(parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function revealScript(chunks) {
  const parts = [
    Uint8Array.of(0x00, 0x63),
    pushData(Uint8Array.of(0x6f, 0x72, 0x64)),
    Uint8Array.of(0x01, 0x01),
    pushData(new TextEncoder().encode('text/plain')),
  ];
  for (const chunk of chunks) {
    parts.push(Uint8Array.of(0x01, 0x05));
    parts.push(pushData(chunk));
  }
  parts.push(Uint8Array.of(0x00));
  parts.push(pushData(new TextEncoder().encode('hi')));
  parts.push(Uint8Array.of(0x68));
  return concat(parts);
}

function fixtureHex(name) {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8').trim();
}

// Committed from ordinals.com/r/metadata/ for FUN! #1
// ab924ff229beca227bf40221faf492a20b5e2ee4f084524c84a5f98b80fe527fi0
const FUN1_ONCHAIN_HEX = fixtureHex('fun-1-tag5.hex');
// Committed from ordinals.com/r/metadata/ for the FUN! parent
// b1ef66c2d1a047cbaa6260b74daac43813924378fe08ef8545da4cb79e8fcf00i0
const FUN_PARENT_ONCHAIN_HEX = fixtureHex('fun-parent-tag5.hex');

test('download hex equals show hex for every item in the six data files', () => {
  for (const name of DATA_FILES) {
    const rows = load(name);
    if (name === 'opium') assert.equal(rows.length, 777);
    for (const item of rows) {
      for (const options of [{ shape: 'map' }, { shape: 'map', includeName: true }, { shape: 'attributes' }]) {
        const show = toHex(options.shape === 'attributes' ? encodeKitTag5(item) : encodeKitTag5Choice(item, options));
        const download = toHex(encodeKitTag5Choice(item, options));
        assert.equal(download, show, `${name} #${item.n} ${options.shape}`);
      }
    }
  }
});

test('FUN #0 name stays FUN! #0 (Parent) and other FUN names stay unchanged', () => {
  const fun = load('fun');
  const parent = fun.find((item) => item.n === 0);
  assert.equal(parent.name, 'FUN! #0 (Parent)');
  assert.equal(kitTag5Name(parent), 'FUN! #0 (Parent)');
  assert.equal(kitTag5Metadata(parent).name, 'FUN! #0 (Parent)');
  for (const item of fun) {
    if (item.n === 0) continue;
    assert.equal(kitTag5Name(item), item.name, item.name);
    assert.equal(kitTag5Metadata(item).name, item.name, item.name);
  }
  assert.equal(kitTag5Name({ name: 'Ord Puppets #7', n: 7 }), 'Ord Puppets #7');
});

test('on-chain map encodes FUN #1 to the real Tag 5 bytes', () => {
  const item = load('fun').find((row) => row.n === 1);
  assert.deepEqual(Object.keys(item.t), ['MODEL', 'MOOD', 'SIGN', 'PROP', 'BACKGROUND']);
  const value = kitTag5OnChainMap(item);
  assert.deepEqual(value, {
    MODEL: 'PARKER',
    MOOD: 'HAPPY',
    SIGN: 'ARIES',
    PROP: 'NONE',
    BACKGROUND: 'GREEN',
  });
  const hex = toHex(encodeKitTag5Choice(item, { shape: 'map' }));
  assert.equal(hex, FUN1_ONCHAIN_HEX);
  assert.equal(FUN1_ONCHAIN_HEX.length / 2, 63);
  assert.deepEqual(decodeCbor(hexToBytes(hex)), decodeCbor(hexToBytes(FUN1_ONCHAIN_HEX)));
});

test('on-chain map encodes the FUN parent to the real Tag 5 bytes', () => {
  const item = load('fun').find((row) => row.n === 0);
  assert.equal(item.name, 'FUN! #0 (Parent)');
  assert.deepEqual(Object.keys(item.t), [
    'PHOTOGRAPHER',
    'CAMERA',
    'FILM',
    'LENS',
    'SHUTTER SPEED',
    'APERTURE',
    'MODELS',
    'PHOTOS',
    'LOCATION',
    'CREW',
    'PATRON',
    'LICENSE',
  ]);
  assert.deepEqual(item.t.CREW, {
    ASSISTANCE: ['ARIAS BURDELLI', 'NAS NIXX'],
    MAKEUP: [
      'EDEN SYMONE LATTANZIO',
      'MIMI MEYER',
      'SAMANTHA LEPRE',
      'LISETTE SANTANA',
      'JESSICA VERGON',
      'PON',
      'MAYA NAKARA SRUOCH',
    ],
    HAIR: ['JAKI ICHU', 'JOCELYN VEGA', 'JEFFERSON TANGRADI'],
  });
  const hex = toHex(encodeKitTag5Choice(item, { shape: 'map' }));
  assert.equal(hex, FUN_PARENT_ONCHAIN_HEX);
  assert.equal(FUN_PARENT_ONCHAIN_HEX.length / 2, 418);
  assert.deepEqual(decodeCbor(hexToBytes(hex)), decodeCbor(hexToBytes(FUN_PARENT_ONCHAIN_HEX)));
});

test('on-chain map keeps integers, booleans, and null', () => {
  const item = {
    n: 1,
    name: 'X #1',
    t: { COUNT: '100', FLAG: true, EMPTY: null, PAD: '01', RATIO: '1/2' },
  };
  assert.deepEqual(kitTag5OnChainMap(item), {
    COUNT: 100,
    FLAG: true,
    EMPTY: null,
    PAD: '01',
    RATIO: '1/2',
  });
  assert.equal('name' in kitTag5OnChainMap(item), false);
  assert.equal(kitTag5OnChainMap(item, { includeName: true }).name, 'X #1');
});

test('chunking splits at 520 bytes', () => {
  assert.equal(tag5Chunks(new Uint8Array(520)).length, 1);
  assert.equal(tag5Chunks(new Uint8Array(521)).length, 2);
  assert.equal(tag5Chunks(new Uint8Array(1040)).length, 2);
  assert.equal(tag5Chunks(new Uint8Array(1041)).length, 3);
  assert.equal(tag5Chunks(new Uint8Array(520))[0].length, 520);
  assert.equal(tag5Chunks(new Uint8Array(521))[1].length, 1);
  const plan = buildTag5({ foo: 'bar' });
  assert.equal(plan.chunks.length, 1);
  assert.equal(plan.byteLength, plan.bytes.length);
});

test('validator decodes the docs example and reports CBOR problems', () => {
  const docs = { foo: 'bar', baz: [null, true, false, 0] };
  const hex = toHex(encodeCbor(docs));
  const ok = validateTag5(hex);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, docs);
  assert.match(ok.text, /foo: bar/);
  assert.match(renderTag5Value(docs), /baz:/);

  const truncated = validateTag5('a1');
  assert.equal(truncated.ok, false);
  assert.match(truncated.errors.join(' '), /offset/);

  const trailing = validateTag5(`${hex}00`);
  assert.equal(trailing.ok, false);
  assert.match(trailing.errors.join(' '), /Trailing bytes/);
  assert.deepEqual(trailing.value, docs);

  const tagged = validateTag5(`c0${hex}`);
  assert.equal(tagged.ok, true);
  assert.match(tagged.warnings.join(' '), /may fail to display in ord/);
  assert.deepEqual(tagged.value, docs);

  const indefinite = validateTag5('9f01ff');
  assert.equal(indefinite.ok, true);
  assert.match(indefinite.warnings.join(' '), /Indefinite-length/);
  assert.deepEqual(indefinite.value, [1]);

  const dup = validateTag5(toHex(Uint8Array.of(0xa2, 0x61, 0x61, 0x01, 0x61, 0x61, 0x02)));
  assert.match(dup.warnings.join(' '), /Duplicate map key/);

  const payload = encodeCbor(docs);
  const mid = Math.max(1, Math.floor(payload.length / 2));
  const script = revealScript([payload.subarray(0, mid), payload.subarray(mid)]);
  const fromScript = validateTag5(toHex(script));
  assert.equal(fromScript.ok, true, fromScript.errors.join(' '));
  assert.equal(fromScript.source, 'script');
  assert.equal(fromScript.chunks.length, 2);
  assert.deepEqual(fromScript.value, docs);

  const tooLong = revealScript([new Uint8Array(521)]);
  const longResult = validateTag5(toHex(tooLong));
  assert.equal(longResult.ok, false);
  assert.match(longResult.errors.join(' '), /520/);
});

test('__proto__ as a map key does not change any prototype', () => {
  const hex = 'a1695f5f70726f746f5f5f6178';
  const before = Object.getOwnPropertyDescriptor(Object.prototype, 'polluted');
  const result = validateTag5(hex);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.getOwnPropertyDescriptor(Object.prototype, 'polluted'), before);
  assert.equal(Object.getOwnPropertyDescriptor(result.value, '__proto__').value, 'x');
  assert.equal(Object.getPrototypeOf(result.value), Object.prototype);
});

test('byte strings render as uppercase hex', () => {
  const hex = toHex(encodeCbor(new Uint8Array([0x0a, 0xbc])));
  const result = validateTag5(hex);
  assert.equal(result.ok, true);
  assert.equal(result.text, '0ABC');
});
