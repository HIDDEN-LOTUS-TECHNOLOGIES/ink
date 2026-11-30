import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidInscriptionId, parseInscriptionId } from '../inscriptionId.js';

const id = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1fi0';
const txid = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

test('parses a canonical inscription id', () => {
  assert.deepEqual(parseInscriptionId(id), { txid, index: 0, id });
  assert.equal(isValidInscriptionId(id), true);
  assert.equal(parseInscriptionId(`  ${id.toUpperCase()}  `).id, id);
  assert.equal(parseInscriptionId(`"${id}"`).id, id);
  assert.equal(isValidInscriptionId(id.toUpperCase()), true);
  assert.equal(parseInscriptionId(`${txid}i12`).index, 12);
  assert.equal(parseInscriptionId(`${txid}i4294967295`).index, 4294967295);
});

test('accepts an ordinals.com url and nothing else', () => {
  assert.equal(parseInscriptionId(`https://ordinals.com/inscription/${id}`).id, id);
  assert.equal(parseInscriptionId(`https://ordinals.com/content/${id.toUpperCase()}`).id, id);
  assert.equal(parseInscriptionId(`https://www.ordinals.com/r/inscription/${id}?sat=1`).id, id);
  assert.equal(parseInscriptionId(`ordinals.com/inscription/${id}`).id, id);
  assert.equal(parseInscriptionId(`https://ordinals.com/r/metadata/${txid}i2/extra`).id, `${txid}i2`);
  assert.equal(parseInscriptionId(`https://ordinals.com/inscription/${txid}i01`), null);
  assert.equal(parseInscriptionId(`https://ordinals.com/inscription/${txid}i1extra`), null);
  assert.equal(parseInscriptionId(`https://example.com/inscription/${id}`), null);
  assert.equal(parseInscriptionId(`https://ordinals.com.evil/inscription/${id}`), null);
  assert.equal(parseInscriptionId(`https://evilordinals.com/inscription/${id}`), null);
  assert.equal(parseInscriptionId(`javascript:https://ordinals.com/inscription/${id}`), null);
});

test('decodes a percent-encoded id and leaves a bad escape alone', () => {
  const encoded = `${txid}%690`;
  assert.equal(parseInscriptionId(encoded).id, `${txid}i0`);
  assert.equal(parseInscriptionId(`https://ordinals.com/inscription/${encoded}`).id, `${txid}i0`);
  assert.equal(parseInscriptionId(`https://ordinals.com/r/children/${encoded}/2`).id, `${txid}i0`);
  assert.equal(parseInscriptionId(`https://ordinals.com/r/metadata/${encoded}/extra`).id, `${txid}i0`);
  assert.equal(parseInscriptionId(`${txid}%`), null);
  assert.equal(parseInscriptionId(`https://ordinals.com/inscription/${txid}%`), null);
});

test('rejects ids that are not txid i index', () => {
  for (const bad of ['', 'nope', txid, `${txid}i`, `${id}extra`, `${txid}i-1`, 'i0', `${'g'.repeat(64)}i0`, `${txid}i${0x100000000}`, `${txid}i00`, `${txid}i01`]) {
    assert.equal(parseInscriptionId(bad), null, bad);
    assert.equal(isValidInscriptionId(bad), false);
  }
});
