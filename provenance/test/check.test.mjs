import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseCanonicalInscriptionId } from '../../kit/inscriptionId.js';
import { childrenUrl, inscriptionUrl, parentsUrl } from '../../lookup/ordinals.js';
import {
  PAGE_CAP,
  checkProvenance,
  classifyChild,
  collectionChildIds,
  collectPagedIds,
  createLimiter,
  parseChildList,
  parsePastedId,
  resultsToCsv,
} from '../check.js';

const parent = 'b1ef66c2d1a047cbaa6260b74daac43813924378fe08ef8545da4cb79e8fcf00i0';
const child1 = 'ab924ff229beca227bf40221faf492a20b5e2ee4f084524c84a5f98b80fe527fi0';
const child2 = 'ab924ff229beca227bf40221faf492a20b5e2ee4f084524c84a5f98b80fe527fi1';
const opium = '847e537a98138652ecc7121b87fd13a1c057bcb38812bbf4c885a3e10dc0d2dci0';
const otherParent = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1fi0';
const txid = parent.slice(0, 64);

const readFixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

function response(text, status = 200) {
  return { status, ok: status >= 200 && status < 300, async text() { return text; } };
}

function jsonResponse(body, status = 200) {
  return response(JSON.stringify(body), status);
}

function mockFetch(routes, options = {}) {
  const calls = [];
  let inFlight = 0;
  let peak = 0;
  const delay = options.delay ?? 0;
  const fetchImpl = async (url) => {
    const key = String(url);
    calls.push(key);
    inFlight += 1;
    if (inFlight > peak) peak = inFlight;
    try {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      const hit = routes[key];
      if (!hit) return response('missing', 404);
      return typeof hit === 'function' ? hit() : hit;
    } finally {
      inFlight -= 1;
    }
  };
  return {
    fetchImpl,
    calls,
    get peak() { return peak; },
  };
}

function inscriptionRecord(id, extra = {}) {
  return {
    charms: [],
    content_type: 'image/png',
    content_length: 12,
    delegate: null,
    fee: 1000,
    height: 800000,
    id,
    number: 42,
    output: `${id.slice(0, 64)}:0`,
    sat: null,
    satpoint: `${id.slice(0, 64)}:0:0`,
    timestamp: 1700000000,
    value: 546,
    address: 'bc1qexample',
    ...extra,
  };
}

test('parses valid ids, urls, and uppercase, and rejects a leading-zero index', () => {
  assert.equal(parsePastedId(child1).id, child1);
  assert.equal(parsePastedId(`  ${child1.toUpperCase()}  `).id, child1);
  assert.equal(parsePastedId(`https://ordinals.com/inscription/${child1}`).id, child1);
  assert.equal(parsePastedId(`https://ordinals.com/r/inscription/${child1.toUpperCase()}`).id, child1);
  assert.equal(parsePastedId(`ordinals.com/inscription/${parent}`).id, parent);
  assert.equal(parsePastedId(`${txid}i01`), null);
  assert.equal(parseCanonicalInscriptionId(`${txid}i01`), null);
  assert.equal(parsePastedId('not-an-id'), null);
});

test('flags duplicate ids and keeps bad tokens', () => {
  const parsed = parseChildList(`${child1}\n${child1.toUpperCase()}, ${child2}; nope ${txid}i01`);
  assert.deepEqual(parsed.uniqueIds, [child1, child2]);
  assert.deepEqual(parsed.duplicates, [child1]);
  assert.equal(parsed.bad.length, 2);
  assert.match(parsed.bad[1].reason, /leading zero/);
});

test('collection ids come from the data file and skip the parent, without a hardcoded supply', () => {
  const items = JSON.parse(read('data/fun.json'));
  const ids = collectionChildIds(items, parent);
  assert.equal(ids.includes(parent), false);
  assert.equal(ids[0], child1);
  assert.equal(ids.length, items.length - 1);
  assert.doesNotMatch(read('provenance/check.js'), /\b101\b/);
  assert.doesNotMatch(read('provenance/provenance.js'), /\b101\b/);
});

test('classifies recognized, different parent, no parent, 404, and bad JSON', async () => {
  const recognized = classifyChild({
    parentId: parent,
    childId: child1,
    parents: [parent],
  });
  assert.equal(recognized.status, 'recognized');

  const different = classifyChild({
    parentId: parent,
    childId: child2,
    parents: [otherParent],
  });
  assert.equal(different.status, 'different');
  assert.match(different.reason, new RegExp(otherParent));

  const none = classifyChild({ parentId: parent, childId: opium, parents: [] });
  assert.equal(none.status, 'none');
  assert.match(none.reason, /Tag 3/);
  assert.match(none.reason, /cannot be added later/);
  assert.match(none.reason, /docs.ordinals.com\/inscriptions\/provenance.html/);

  const missing = classifyChild({
    parentId: parent,
    childId: child1,
    inscriptionError: Object.assign(new Error('missing'), { code: 'not-found' }),
  });
  assert.equal(missing.status, 'missing');

  const badJson = classifyChild({
    parentId: parent,
    childId: child1,
    parentsError: Object.assign(new Error('ordinals.com did not return id page JSON.'), { code: 'bad-json' }),
  });
  assert.equal(badJson.status, 'error');
});

test('FUN child #1 parents fixture names the FUN parent', async () => {
  const parents = readFixture('fun-child-1-parents.json');
  const inscription = readFixture('fun-child-1-inscription.json');
  const parentRecord = readFixture('fun-parent-inscription.json');
  const children0 = readFixture('fun-parent-children-0.json');
  assert.deepEqual(parents.ids, [parent]);
  assert.equal(parents.more, false);

  const routes = {
    [inscriptionUrl(parent)]: jsonResponse(parentRecord),
    [childrenUrl(parent, 0)]: jsonResponse({ ids: [child1], more: false, page: 0 }),
    [inscriptionUrl(child1)]: jsonResponse(inscription),
    [parentsUrl(child1, 0)]: jsonResponse(parents),
  };
  const { fetchImpl, calls } = mockFetch(routes);
  const result = await checkProvenance({ parent, childrenText: child1 }, { fetch: fetchImpl });
  assert.equal(result.parent.record.number, 69483963);
  assert.equal(result.parent.record.contentType, 'text/plain;charset=utf-8');
  assert.equal(result.rows[0].status, 'recognized');
  assert.equal(result.counts.liveChildren, 1);
  assert.equal(calls.every((url) => url.startsWith('https://ordinals.com/r/')), true);
  assert.equal(calls.some((url) => url.includes('mempool')), false);
  assert.equal(children0.ids[0], child1);
  assert.equal(children0.more, true);
  assert.equal(children0.ids.length, 100);
});

test('OPIUM item fixture has no parent', async () => {
  const routes = {
    [inscriptionUrl(parent)]: jsonResponse(readFixture('fun-parent-inscription.json')),
    [childrenUrl(parent, 0)]: jsonResponse({ ids: [child1], more: false, page: 0 }),
    [inscriptionUrl(opium)]: jsonResponse(readFixture('opium-1-inscription.json')),
    [parentsUrl(opium, 0)]: jsonResponse(readFixture('opium-1-parents.json')),
  };
  const { fetchImpl } = mockFetch(routes);
  const result = await checkProvenance({ parent, childrenText: opium }, { fetch: fetchImpl });
  assert.equal(result.rows[0].status, 'none');
  assert.equal(result.extra.includes(child1), true);
});

test('pages children across 2 pages and lists extras from the live index', async () => {
  const routes = {
    [inscriptionUrl(parent)]: jsonResponse(readFixture('fun-parent-inscription.json')),
    [childrenUrl(parent, 0)]: jsonResponse({ ids: [child1], more: true, page: 0 }),
    [childrenUrl(parent, 1)]: jsonResponse({ ids: [child2], more: false, page: 1 }),
    [inscriptionUrl(child1)]: jsonResponse(readFixture('fun-child-1-inscription.json')),
    [parentsUrl(child1, 0)]: jsonResponse(readFixture('fun-child-1-parents.json')),
  };
  const { fetchImpl, calls } = mockFetch(routes);
  const result = await checkProvenance({ parent, childrenText: child1 }, { fetch: fetchImpl });
  assert.deepEqual(result.liveChildren, [child1, child2]);
  assert.equal(result.livePages, 2);
  assert.deepEqual(result.extra, [child2]);
  assert.equal(result.rows.at(-1).status, 'extra');
  assert.equal(calls.includes(childrenUrl(parent, 1)), true);
  assert.equal(calls.includes(childrenUrl(parent, 2)), false);
});

test('stops at the 200 page cap', async () => {
  const fetchImpl = async (url) => {
    const text = String(url);
    if (text === inscriptionUrl(parent)) return jsonResponse(readFixture('fun-parent-inscription.json'));
    const match = text.match(/\/r\/children\/[^/]+(?:\/(\d+))?$/);
    if (match) {
      const page = match[1] ? Number(match[1]) : 0;
      return jsonResponse({ ids: [child1], more: true, page });
    }
    if (text === inscriptionUrl(child1)) return jsonResponse(readFixture('fun-child-1-inscription.json'));
    if (text.startsWith(parentsUrl(child1))) return jsonResponse(readFixture('fun-child-1-parents.json'));
    return response('missing', 404);
  };
  const paged = await collectPagedIds(fetchImpl, (n) => childrenUrl(parent, n), { cap: PAGE_CAP });
  assert.equal(paged.pages, 200);
  assert.equal(paged.capped, true);
  assert.equal(paged.ids.length, 200);

  const result = await checkProvenance({ parent, childrenText: child1 }, { fetch: fetchImpl });
  assert.equal(result.liveCapped, true);
  assert.equal(result.livePages, 200);
});

test('classifies a 404 child and a bad JSON parents page', async () => {
  const missingId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaai0';
  const badId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbi0';
  const routes = {
    [inscriptionUrl(parent)]: jsonResponse(readFixture('fun-parent-inscription.json')),
    [childrenUrl(parent, 0)]: jsonResponse({ ids: [], more: false, page: 0 }),
    [inscriptionUrl(missingId)]: response('inscription not found', 404),
    [parentsUrl(missingId, 0)]: response('missing', 404),
    [inscriptionUrl(badId)]: jsonResponse(inscriptionRecord(badId)),
    [parentsUrl(badId, 0)]: response('not-json', 200),
  };
  const { fetchImpl } = mockFetch(routes);
  const result = await checkProvenance(
    { parent, childrenText: `${missingId}\n${badId}\nnope` },
    { fetch: fetchImpl },
  );
  assert.equal(result.rows[0].status, 'missing');
  assert.equal(result.rows[1].status, 'error');
  assert.match(result.rows[1].reason, /JSON/);
  assert.equal(result.rows[2].status, 'bad');
});

test('request concurrency never exceeds 4', async () => {
  const kids = Array.from({ length: 8 }, (_, i) => `${'c'.repeat(63)}${i.toString(16)}i0`);
  const routes = {
    [inscriptionUrl(parent)]: jsonResponse(readFixture('fun-parent-inscription.json')),
    [childrenUrl(parent, 0)]: jsonResponse({ ids: kids, more: false, page: 0 }),
  };
  for (const id of kids) {
    routes[inscriptionUrl(id)] = jsonResponse(inscriptionRecord(id));
    routes[parentsUrl(id, 0)] = jsonResponse({ ids: [parent], more: false, page: 0 });
  }
  const limiter = createLimiter(4);
  const mocked = mockFetch(routes, { delay: 20 });
  const result = await checkProvenance(
    { parent, childrenText: kids.join('\n') },
    { fetch: mocked.fetchImpl, limiter },
  );
  assert.equal(result.counts.recognized, 8);
  assert.ok(limiter.peak <= 4, `limiter peak ${limiter.peak}`);
  assert.ok(mocked.peak <= 4, `fetch peak ${mocked.peak}`);
  assert.ok(limiter.peak >= 2);
});

test('csv includes status and duplicate flags', async () => {
  const routes = {
    [inscriptionUrl(parent)]: jsonResponse(readFixture('fun-parent-inscription.json')),
    [childrenUrl(parent, 0)]: jsonResponse({ ids: [child1], more: false, page: 0 }),
    [inscriptionUrl(child1)]: jsonResponse(readFixture('fun-child-1-inscription.json')),
    [parentsUrl(child1, 0)]: jsonResponse(readFixture('fun-child-1-parents.json')),
  };
  const { fetchImpl } = mockFetch(routes);
  const result = await checkProvenance({ parent, childrenText: `${child1}\n${child1}` }, { fetch: fetchImpl });
  const csv = resultsToCsv(result);
  assert.match(csv, /Recognized child/);
  assert.match(csv, /yes/);
  assert.equal(result.duplicates[0], child1);
});

test('provenance page keeps CSP first, role=status, and no wallet code', () => {
  const html = read('provenance/index.html');
  const js = read('provenance/provenance.js') + read('provenance/check.js');
  assert.match(html, /<head>\s*<meta http-equiv="Content-Security-Policy"/);
  assert.match(html, /default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self' https:\/\/ordinals.com; font-src 'self'; base-uri 'none'; form-action 'none'/);
  assert.match(html, /id="status" role="status"/);
  assert.match(html, /Unconfirmed reveals may not show yet/);
  assert.doesNotMatch(js, /mempool|wallet|signPsbt|broadcast/i);
  assert.match(read('index.html'), /href="\/provenance\/"/);
  assert.match(read('sitemap.xml'), /https:\/\/ink.hiddenlotus.tech\/provenance\//);
});
