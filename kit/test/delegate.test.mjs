import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  checkDelegateOnline,
  decodeDelegateTag11,
  decodeDelegateTag11Hex,
  delegateInscriptionUrl,
  delegateTag11Hex,
  encodeDelegateTag11,
  isValidInscriptionId,
} from '../delegateInscription.js';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

// docs.ordinals.com/inscriptions/delegate.html — Example
const docsId = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1fi0';
const docsHex = '1f1e1d1c1b1a191817161514131211100f0e0d0c0b0a09080706050403020100';

function idWithIndex(index) {
  return `${docsId.slice(0, -1)}${index}`;
}

test('docs Tag 11 example encodes and decodes the delegate id', () => {
  assert.equal(delegateTag11Hex(docsId), docsHex);
  assert.equal(decodeDelegateTag11Hex(docsHex), docsId);
  assert.equal(decodeDelegateTag11Hex(`0x${docsHex}`), docsId);
  assert.equal(delegateTag11Hex(docsId.toUpperCase()), docsHex);
});

test('Tag 11 round-trips indexes 0, 1, 255, 256, and 65536', () => {
  // Same inscription ID encoding as the parent field.
  // docs.ordinals.com/inscriptions/provenance.html — i255 and i256 examples.
  const vectors = [
    [0, docsHex],
    [1, `${docsHex}01`],
    [255, `${docsHex}ff`],
    [256, `${docsHex}0001`],
    [65536, `${docsHex}000001`],
  ];
  for (const [index, hex] of vectors) {
    const id = idWithIndex(index);
    assert.equal(delegateTag11Hex(id), hex, `encode i${index}`);
    assert.equal(decodeDelegateTag11Hex(hex), id, `decode i${index}`);
    assert.equal(decodeDelegateTag11(encodeDelegateTag11(id)), id, `round trip i${index}`);
  }
});

test('Tag 11 accepts canonical indexes and rejects trailing-zero encodings', () => {
  assert.equal(decodeDelegateTag11Hex(docsHex), docsId);
  assert.equal(decodeDelegateTag11Hex(`${docsHex}01`), idWithIndex(1));
  assert.equal(decodeDelegateTag11Hex(`${docsHex}0001`), idWithIndex(256));
  assert.throws(() => decodeDelegateTag11Hex(`${docsHex}0100`), /non-canonical inscription index/);
  assert.throws(() => decodeDelegateTag11Hex(`${docsHex}00`), /non-canonical inscription index/);
});

test('Tag 11 rejects a bad id, odd hex, a short buffer, and a long buffer', () => {
  assert.equal(isValidInscriptionId(docsId), true);
  assert.throws(() => encodeDelegateTag11('nope'), /Invalid delegate inscription ID/);
  assert.throws(() => encodeDelegateTag11(`${docsId.slice(0, -1)}01`), /Invalid delegate inscription ID/);
  assert.throws(() => decodeDelegateTag11Hex('abc'), /even-length hexadecimal/);
  assert.throws(() => decodeDelegateTag11Hex('zz'), /even-length hexadecimal/);
  assert.throws(() => decodeDelegateTag11(new Uint8Array(31)), /too short/);
  assert.throws(() => decodeDelegateTag11(new Uint8Array(37)), /index too large/);
});

test('optional online check uses the official /r/inscription URL', () => {
  assert.equal(delegateInscriptionUrl(docsId), `https://ordinals.com/r/inscription/${docsId}`);
  assert.equal(delegateInscriptionUrl(docsId.toUpperCase()), `https://ordinals.com/r/inscription/${docsId}`);
  assert.throws(() => delegateInscriptionUrl('not-an-id'), /inscription id/);
});

function jsonResponse(body, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async text() { return JSON.stringify(body); },
  };
}

test('optional online check reports existence and content type', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return jsonResponse({
      id: docsId,
      content_type: 'image/png',
    });
  };
  const result = await checkDelegateOnline(docsId, fetchImpl);
  assert.deepEqual(calls, [`https://ordinals.com/r/inscription/${docsId}`]);
  assert.equal(result.exists, true);
  assert.equal(result.contentType, 'image/png');
  assert.match(result.message, /Content type: image\/png/);
});

test('optional online check shows a clear 429 message and does not retry', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { status: 429, ok: false, async text() { return 'slow down'; } };
  };
  await assert.rejects(() => checkDelegateOnline(docsId, fetchImpl), /429 \(rate limited\).*does not retry/);
  assert.equal(calls, 1);
});

test('optional online check shows a clear message on 404, HTTP error, and network failure', async () => {
  await assert.rejects(
    () => checkDelegateOnline(docsId, async () => ({ status: 404, ok: false, async text() { return ''; } })),
    /was not found/,
  );
  await assert.rejects(
    () => checkDelegateOnline(docsId, async () => ({ status: 503, ok: false, async text() { return ''; } })),
    /returned 503.*does not retry/,
  );
  await assert.rejects(
    () => checkDelegateOnline(docsId, async () => { throw new Error('offline'); }),
    /Could not reach ordinals.com \(offline\).*does not retry/,
  );
  let calls = 0;
  await assert.rejects(
    () => checkDelegateOnline(docsId, async () => {
      calls += 1;
      return { status: 500, ok: false, async text() { return ''; } };
    }),
    /returned 500/,
  );
  assert.equal(calls, 1);
});

test('kit Delegate panel stays in the existing page style', () => {
  const html = read('kit/index.html');
  const js = read('kit/kit.js');
  const css = read('kit/kit.css');
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self' https:\/\/ordinals.com;/);
  assert.match(html, /<h2>Delegate<\/h2>/);
  assert.match(html, /for="delegateId"/);
  assert.match(html, /for="delegateHex"/);
  assert.match(html, /id="delegateCheck"/);
  assert.match(html, /Check ordinals.com \(optional\)/);
  assert.match(html, /id="delegateOut" role="status"/);
  assert.match(js, /checkDelegateOnline/);
  assert.match(js, /\$\('#delegateOut'\)\.textContent/);
  assert.doesNotMatch(js, /delegateOut'\)\.innerHTML/);
  assert.match(css, /#delegateOut/);
  const merge = read('kit/merge/index.html');
  assert.match(merge, /connect-src 'self';/);
  assert.doesNotMatch(merge, /connect-src 'self' https:\/\/ordinals.com/);
});
