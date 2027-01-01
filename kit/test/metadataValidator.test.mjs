import assert from 'node:assert/strict';
import test from 'node:test';
import { TIER_CUT, standardScores } from '../../assets/rarity.js';
import { chunkedTagScriptBytes, encodeCbor, kitTag5ScriptBytes } from '../cbor.js';
import { normalizeCollection, partitionByInscriptionId } from '../convert.js';
import { MetadataValidator, byteSize } from '../metadataValidator.js';

const id = (ch, n = 0) => `${ch.repeat(64)}i${n}`;

test('rejects non-array data', () => {
  const result = MetadataValidator.validateJSONMetadata({ not: 'array' });
  assert.equal(result.valid, false);
  assert.equal(result.errors[0].field, 'root');
  assert.match(result.errors[0].message, /must be an array/);
});

test('rejects empty arrays', () => {
  const result = MetadataValidator.validateJSONMetadata([]);
  assert.equal(result.valid, false);
  assert.match(result.errors[0].message, /cannot be empty/);
});

test('rejects arrays exceeding max items', () => {
  const largeArray = Array(10001).fill({ id: 'test', name: 'Test' });
  const result = MetadataValidator.validateJSONMetadata(largeArray);
  assert.equal(result.valid, false);
  assert.match(result.errors[0].message, /exceeds maximum size/);
});

test('validates correct metadata structure', () => {
  const result = MetadataValidator.validateJSONMetadata([
    { id: id('a'), name: 'Test Item 1', attributes: [{ trait_type: 'Background', value: 'Blue' }, { trait_type: 'Rarity', value: 'Common' }] },
    { id: id('b', 1), meta: { name: 'Test Item 2', attributes: [{ trait_type: 'Background', value: 'Red' }] } },
  ]);
  assert.equal(result.valid, true);
  assert.equal(result.stats.totalItems, 2);
  assert.equal(result.stats.validItems, 2);
  assert.equal(result.stats.traitCategories, 2);
});

test('detects invalid, missing, and duplicate inscription IDs', () => {
  const bad = MetadataValidator.validateJSONMetadata([{ id: 'invalid-id', name: 'Test' }]);
  assert.equal(bad.valid, false);
  assert.equal(bad.stats.badIds, 1);
  const missing = MetadataValidator.validateJSONMetadata([{ id: id('a') }]);
  assert.equal(missing.valid, false);
  assert.ok(missing.errors.some((e) => e.field === 'name'));
  const dup = MetadataValidator.validateJSONMetadata([
    { id: id('a'), name: 'A' },
    { id: id('a'), name: 'B' },
  ]);
  assert.equal(dup.stats.duplicateIds, 1);
  assert.equal(dup.stats.missingIds, 0);
});

test('validates attribute structure and trait warnings', () => {
  const invalid = MetadataValidator.validateJSONMetadata([{
    id: id('a'),
    name: 'Test',
    attributes: [{ trait_type: 'Valid', value: 'Good' }, { trait_type: '', value: 'Bad' }, { trait_type: 'Missing' }],
  }]);
  assert.equal(invalid.valid, false);
  const none = MetadataValidator.validateJSONMetadata([{ id: id('a'), name: 'Test 1' }, { id: id('b', 1), name: 'Test 2' }]);
  assert.equal(none.valid, true);
  assert.equal(none.warnings[0].field, 'attributes');
  const many = [{ trait_type: 'T', value: 'V' }];
  const attributes = Array.from({ length: 101 }, (_, i) => ({ trait_type: `Trait${i}`, value: 'Value' }));
  const wide = MetadataValidator.validateJSONMetadata([{ id: id('a'), name: 'Test', attributes }]);
  assert.ok(wide.warnings.some((w) => w.field === 'attributes'));
  assert.equal(many.length, 1);
});

test('calculates statistics', () => {
  const result = MetadataValidator.validateJSONMetadata([
    { id: id('a'), name: 'Test 1', attributes: [{ trait_type: 'A', value: '1' }, { trait_type: 'B', value: '2' }] },
    { id: id('b', 1), name: 'Test 2', attributes: [{ trait_type: 'A', value: '3' }] },
  ]);
  assert.equal(result.stats.averageTraitsPerItem, 1.5);
  assert.equal(result.stats.traitKeys.length, 2);
});

test('CBOR metadata checks', () => {
  assert.equal(MetadataValidator.validateCBORMetadata({ name: '', description: 'Test' }).valid, false);
  assert.ok(MetadataValidator.validateCBORMetadata({ name: 'Test', description: '' }).warnings.some((w) => w.field === 'description'));
  assert.equal(MetadataValidator.validateCBORMetadata({ name: 'Test', image: `/content/${id('a')}` }).valid, true);
  assert.equal(MetadataValidator.validateCBORMetadata({ name: 'Test', image: '/content/invalid-id' }).valid, false);
  assert.equal(MetadataValidator.validateCBORMetadata({ name: 'Test', image: 'https://example.com/image.png' }).valid, true);
  assert.equal(MetadataValidator.validateCBORMetadata({ name: 'Test', image: 'not-a-valid-url' }).valid, false);
  assert.equal(MetadataValidator.validateCBORMetadata({ name: 'Test', image: 'data:image/png;base64,aaaa' }).valid, true);
  assert.equal(MetadataValidator.validateCBORMetadata({ name: 'Test', attributes: [{ trait_type: 'Background', value: 'Blue' }, { trait_type: 'Rarity', value: 5 }] }).valid, true);
  assert.equal(MetadataValidator.validateCBORMetadata({ name: 'Test', attributes: [{ trait_type: '', value: 'Bad' }, { trait_type: 'Missing', value: null }] }).valid, false);
});

test('a large collection of small items does not fail, and one oversized item does', () => {
  const row = (n) => ({
    id: `${(n + 1).toString(16).padStart(64, '0')}i0`,
    name: `Item ${n + 1}`,
    attributes: [{ trait_type: 'Hat', value: 'cap' }],
  });
  const many = MetadataValidator.validateComplete(JSON.stringify(Array.from({ length: 3000 }, (_, n) => row(n))));
  assert.equal(many.valid, true);
  assert.equal(many.errors.filter((e) => e.field === 'fileSize').length, 0);
  assert.doesNotMatch(many.summary, /❌/);
  const largest = many.warnings.find((w) => /Largest item Tag 5 field/.test(w.message));
  assert.ok(largest);
  assert.equal(largest.severity, 'info');
  assert.match(largest.message, /390,000 weight units should be safe/);
  const fileNote = many.warnings.find((w) => /collection file is not one inscription/.test(w.message));
  assert.equal(fileNote.severity, 'info');
  assert.ok(byteSize(JSON.stringify(Array.from({ length: 3000 }, (_, n) => row(n)))) > 400_000);

  const big = MetadataValidator.validateComplete(JSON.stringify([{
    id: `${'a'.repeat(64)}i0`,
    name: 'Big',
    attributes: [{ trait_type: 'Hat', value: 'x'.repeat(401 * 1024) }],
  }]));
  assert.equal(big.valid, false);
  assert.match(big.summary, /❌/);
  assert.ok(big.errors.some((e) => e.field === 'fileSize' && e.severity === 'critical' && /400,000 weight-unit cap/.test(e.message)));
});

test('file size uses Tag 5 CBOR weight and approximates when the text is not JSON', () => {
  assert.equal(MetadataValidator.validateFileSize(JSON.stringify({ test: 'data' })).valid, true);
  const under = MetadataValidator.validateFileSize(JSON.stringify({ data: 'x'.repeat(85 * 1024) }));
  assert.equal(under.warnings.filter((w) => w.field === 'fileSize').length, 0);
  assert.ok(MetadataValidator.tag5FieldWeight(JSON.stringify({ data: 'x'.repeat(85 * 1024) })) <= 390_000);

  let mid = 380_000;
  while (MetadataValidator.tag5FieldWeight(JSON.stringify({ data: 'x'.repeat(mid) })) <= 390_000) mid += 1000;
  while (MetadataValidator.tag5FieldWeight(JSON.stringify({ data: 'x'.repeat(mid) })) > 400_000) mid -= 1000;
  const warned = MetadataValidator.validateFileSize(JSON.stringify({ data: 'x'.repeat(mid) }));
  assert.equal(warned.valid, true);
  const note = warned.warnings.find((w) => w.field === 'fileSize');
  assert.ok(MetadataValidator.tag5FieldWeight(JSON.stringify({ data: 'x'.repeat(mid) })) > 390_000);
  assert.match(note.message, /Tag 5 CBOR/);
  assert.match(note.message, /390,000 weight units should be safe/);
  assert.doesNotMatch(note.message, /409,600|400 KB/);

  const over = MetadataValidator.validateFileSize(JSON.stringify({ data: 'x'.repeat(401 * 1024) }));
  assert.equal(over.valid, false);
  const fail = over.errors.find((e) => e.field === 'fileSize' && e.severity === 'critical' && /400,000 weight-unit cap/.test(e.message));
  assert.ok(fail);
  assert.ok(MetadataValidator.tag5FieldWeight(JSON.stringify({ data: 'x'.repeat(401 * 1024) })) > 400_000);

  const raw = `x`.repeat(390_001);
  assert.equal(MetadataValidator.tag5FieldWeight(raw), null);
  const approx = MetadataValidator.validateFileSize(raw);
  assert.equal(approx.valid, true);
  assert.match(approx.warnings.find((w) => w.field === 'fileSize').message, /past 390,000 bytes, an approximation/);
  assert.match(approx.warnings.find((w) => w.field === 'fileSize').message, /Tag 5 metadata is CBOR/);

  const capped = MetadataValidator.validateFileSize(JSON.stringify({ data: 'x'.repeat(105 * 1024) }), { maxBytes: 100 * 1024, warnBytes: 1024 * 1024 });
  assert.equal(capped.valid, false);
  assert.ok(capped.errors.some((e) => e.field === 'fileSize' && /bytes/.test(e.message)));
  assert.doesNotMatch(capped.errors.map((e) => e.message).join(' '), /\bKB\b/);
});

test('an on-chain collection warns when an image is https or a data URI', () => {
  const content = `/content/${id('d')}`;
  const clean = MetadataValidator.validateJSONMetadata([
    { file: '1.png', meta: { name: 'One', image: content, attributes: [{ trait_type: 'Hat', value: 'cap' }] } },
  ]);
  assert.equal(clean.warnings.some((w) => /off-chain image/.test(w.message)), false);

  const mixed = MetadataValidator.validateJSONMetadata([
    { file: '1.png', meta: { name: 'One', image: 'https://cdn.example/1.png', attributes: [{ trait_type: 'Hat', value: 'cap' }] } },
    { file: '2.png', meta: { name: 'Two', image: 'data:image/png;base64,aaaa', attributes: [{ trait_type: 'Hat', value: 'cap' }] } },
    { file: '3.png', meta: { name: 'Three', attributes: [{ trait_type: 'Hat', value: 'cap' }] } },
  ]);
  const imageWarns = mixed.warnings.filter((w) => /off-chain image/.test(w.message));
  assert.equal(imageWarns.length, 1);
  assert.equal(imageWarns[0].field, 'image');
  assert.match(imageWarns[0].message, /2 on-chain rows use an off-chain image \(https:\/\/, data:image\/, or ipfs:\/\/\)/);
  assert.match(imageWarns[0].message, /\/content\/<inscription id>/);

  const httpTop = MetadataValidator.validateJSONMetadata([
    { file: '1.png', image: ' HTTP://cdn.example/1.png ', meta: { name: 'One', attributes: [{ trait_type: 'Hat', value: 'cap' }] } },
  ]);
  assert.match(httpTop.warnings.find((w) => /off-chain image/.test(w.message)).message, /1 on-chain row uses/);

  const ipfs = MetadataValidator.validateJSONMetadata([
    { file: '1.png', meta: { name: 'One', image: 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi', attributes: [{ trait_type: 'Hat', value: 'cap' }] } },
  ]);
  assert.match(ipfs.warnings.find((w) => /off-chain image/.test(w.message)).message, /1 on-chain row uses an off-chain image/);
  assert.match(ipfs.warnings.find((w) => /off-chain image/.test(w.message)).message, /ipfs:\/\//);

  const marketplace = MetadataValidator.validateJSONMetadata([
    { id: id('a'), name: 'One', image: 'https://cdn.example/1.png', attributes: [{ trait_type: 'Hat', value: 'cap' }] },
  ]);
  assert.equal(marketplace.warnings.some((w) => /off-chain image \(https/.test(w.message)), false);
});

const OFFCHAIN_IMAGE_NOTE = 'These are off-chain image URLs, not on-chain metadata.';

test('off-chain thumbnail fields add one info note', () => {
  const attrs = [{ trait_type: 'Hat', value: 'cap' }];
  const both = MetadataValidator.validateJSONMetadata([
    { id: id('a'), name: 'One', high_res_img_url: 'https://cdn.example/a.png', collection_page_img_url: 'https://cdn.example/b.png', attributes: attrs },
    { id: id('b', 1), meta: { name: 'Two', high_res_img_url: 'https://cdn.example/c.png', attributes: attrs } },
  ]);
  assert.equal(both.warnings.filter((w) => w.message === OFFCHAIN_IMAGE_NOTE).length, 1);
  assert.equal(both.warnings.length, 1);
  assert.equal(both.warnings[0].severity, 'info');
  assert.match(both.summary, /✅/);
  const blank = MetadataValidator.validateJSONMetadata([
    { id: id('a'), name: 'One', high_res_img_url: '  ', attributes: attrs },
  ]);
  assert.equal(blank.warnings.filter((w) => w.message === OFFCHAIN_IMAGE_NOTE).length, 0);
  const viaPage = MetadataValidator.validateComplete(JSON.stringify([
    { id: id('c'), meta: { name: 'Three', collection_page_img_url: 'https://cdn.example/page.png', attributes: attrs } },
  ]));
  assert.equal(viaPage.warnings.filter((w) => w.message === OFFCHAIN_IMAGE_NOTE).length, 1);
});

test('gamma on-chain rows warn that they have no inscription id yet', () => {
  const data = [
    { file: '1.png', meta: { name: 'One', attributes: [{ trait_type: 'Hat', value: 'cap' }] } },
    { file: '2.png', meta: { name: 'Two', attributes: [{ trait_type: 'Hat', value: 'cap' }] } },
  ];
  const result = MetadataValidator.validateJSONMetadata(data);
  assert.equal(result.valid, true);
  assert.equal(result.errors.length, 0);
  assert.equal(result.stats.missingIds, 2);
  assert.deepEqual(result.warnings.map((w) => w.message), [
    '2 rows have no inscription id yet. id-based exports are disabled for those rows.',
  ]);
  const namedByFile = MetadataValidator.validateJSONMetadata([
    { file: '1.png', meta: { attributes: [{ trait_type: 'Hat', value: 'cap' }] } },
  ]);
  assert.equal(namedByFile.errors.filter((e) => e.field === 'name' || e.field === 'id').length, 0);
  assert.ok(namedByFile.warnings.some((w) => w.message === '1 row has no inscription id yet. id-based exports are disabled for those rows.'));
  const plain = MetadataValidator.validateJSONMetadata([{ name: 'Missing', attributes: [{ trait_type: 'Hat', value: 'cap' }] }]);
  assert.equal(plain.valid, false);
  assert.ok(plain.errors.some((e) => e.field === 'id' && e.severity === 'critical'));
});

test('trait hygiene warns and does not rewrite values or ink rarity tiers', () => {
  const data = [
    { id: id('a'), name: 'One', attributes: [
      { trait_type: 'Background', value: 'Sun' },
      { trait_type: 'Background', value: 'Moon' },
      { trait_type: 'Hat', value: 'Cap' },
    ] },
    { id: id('b', 1), name: 'Two', attributes: [{ trait_type: 'background', value: 'Night' }] },
  ];
  const before = JSON.stringify(data);
  const result = MetadataValidator.validateJSONMetadata(data);
  assert.equal(JSON.stringify(data), before);
  assert.equal(result.errors.length, 0);
  const messages = result.warnings.map((w) => w.message);
  assert.ok(messages.includes('Trait "Background" is missing on 1 item. Use "None" instead of leaving it out.'));
  assert.ok(messages.includes('Trait "Hat" is missing on 1 item. Use "None" instead of leaving it out.'));
  assert.ok(messages.includes('Trait "background" is missing on 1 item. Use "None" instead of leaving it out.'));
  assert.ok(messages.includes('Trait keys differ only by case: Background and background.'));
  const dup = result.warnings.find((w) => w.message.includes('Duplicate trait_type'));
  assert.equal(dup.index, 0);
  assert.equal(dup.message, 'Duplicate trait_type "Background" on one item.');
  const items = normalizeCollection(JSON.parse(before));
  assert.deepEqual(items[0].t, { Background: 'Moon', Hat: 'Cap' });
  assert.deepEqual(items[1].t, { background: 'Night' });
  const scored = items.map((item) => ({ ...item, t: { ...item.t } }));
  standardScores(scored);
  assert.equal(scored[0].t.Hat, 'Cap');
  assert.equal(scored[1].t.background, 'Night');
  assert.equal(JSON.stringify(scored).includes('"None"'), false);
  assert.deepEqual(TIER_CUT.map((tier) => [tier[0], tier[1], tier[2]]), [
    ['legendary', 0.01, 'Legendary'],
    ['epic', 0.05, 'Epic'],
    ['rare', 0.15, 'Rare'],
    ['uncommon', 0.4, 'Uncommon'],
    ['common', Infinity, 'Common'],
  ]);
  const padded = MetadataValidator.validateJSONMetadata([
    { id: id('a'), name: 'One', attributes: [{ trait_type: 'Hat', value: 'Cap' }, { trait_type: 'Background', value: 'Sun' }] },
    { id: id('b', 1), name: 'Two', attributes: [{ trait_type: 'Hat', value: 'None' }, { trait_type: 'Background', value: 'Moon' }] },
  ]);
  assert.equal(padded.warnings.length, 0);
  assert.equal(normalizeCollection([
    { id: id('b', 1), name: 'Two', attributes: [{ trait_type: 'Hat', value: 'None' }] },
  ])[0].t.Hat, 'None');
  const caseOnly = MetadataValidator.validateJSONMetadata([
    { id: id('a'), name: 'One', attributes: [{ trait_type: 'Hat', value: 'cap' }, { trait_type: 'hat', value: 'helm' }] },
  ]);
  assert.equal(caseOnly.warnings.some((w) => w.message.includes('Duplicate trait_type')), false);
  assert.ok(caseOnly.warnings.some((w) => w.message === 'Trait keys differ only by case: Hat and hat.'));
});

test('validateComplete', () => {
  const ok = MetadataValidator.validateComplete(JSON.stringify([{ id: id('a'), name: 'Test Item', attributes: [{ trait_type: 'Background', value: 'Blue' }] }]));
  assert.equal(ok.valid, true);
  assert.match(ok.summary, /✅/);
  const huge = MetadataValidator.validateComplete(JSON.stringify({ data: 'x'.repeat(105 * 1024) }), { maxBytes: 100 * 1024, warnBytes: 1024 * 1024 });
  assert.equal(huge.valid, false);
  assert.ok(huge.errors.some((e) => e.severity === 'critical'));
  const bad = MetadataValidator.validateComplete('{ invalid json }');
  assert.ok(bad.errors.some((e) => e.field === 'json'));
});

test('validator and id exporters agree, including uppercase and a leading zero', () => {
  const upper = id('a').toUpperCase();
  const lead = `${'b'.repeat(64)}i01`;
  const data = [
    { id: id('c'), name: 'Good' },
    { id: upper, name: 'Upper' },
    { id: id('c'), name: 'Dup' },
    { id: lead, name: 'Lead' },
    { id: 'nope', name: 'Nope' },
  ];
  const result = MetadataValidator.validateJSONMetadata(data);
  assert.equal(result.stats.badIds, 2);
  assert.equal(result.stats.duplicateIds, 1);
  assert.equal(result.stats.missingIds, 0);
  assert.ok(result.errors.some((row) => row.field === 'id' && String(row.message).includes(lead)));
  assert.ok(result.errors.some((row) => row.field === 'id' && /duplicate/i.test(row.message)));
  const { kept, dropped } = partitionByInscriptionId(normalizeCollection(data));
  assert.deepEqual(kept.map((item) => item.id), [id('c'), id('a')]);
  assert.equal(dropped.length, result.stats.badIds + result.stats.duplicateIds);
  assert.deepEqual(dropped.map((row) => row.reason), [
    'duplicate inscription id',
    'index has a leading zero',
    'not an inscription id',
  ]);
  assert.ok(dropped.every((row) => row.reason && row.id));
});

function statedWeight(message) {
  const match = String(message).match(/([\d,]+) weight units/);
  assert.ok(match, message);
  return Number(match[1].replaceAll(',', ''));
}

function largestNote(result) {
  return result.warnings.find((row) => /Largest item Tag 5 field/.test(row.message));
}

test('per-item Tag 5 weight matches Show metadata hex', () => {
  const ink = {
    n: 1,
    name: 'Ord Puppets #1',
    id: `${'a'.repeat(64)}i0`,
    t: {
      background: 'FUDenza',
      clothe: 'monk',
      notes: 'intellect',
      hand: 'fiat',
      body: 'bera',
      extra: 'ciggy',
      face: 'uwu',
      hat: 'tinfoil',
    },
    score: 157.6508,
  };
  const normalized = normalizeCollection([ink])[0];
  const kit = kitTag5ScriptBytes(normalized);
  const raw = chunkedTagScriptBytes(encodeCbor(ink).length);
  assert.ok(kit > raw);
  assert.ok(kit - raw >= 32 && kit - raw <= 96);
  const inkResult = MetadataValidator.validateFileSize(JSON.stringify([ink]));
  assert.equal(statedWeight(largestNote(inkResult).message), kit);
  assert.equal(inkResult.errors.length, 0);

  const magicEden = {
    id: ink.id,
    meta: {
      name: 'Ord Puppets #1',
      attributes: Object.entries(ink.t).map(([trait_type, value]) => ({ trait_type, value })),
    },
  };
  const fromEden = kitTag5ScriptBytes(normalizeCollection([magicEden])[0]);
  assert.equal(fromEden, kit);
  assert.ok(chunkedTagScriptBytes(encodeCbor(magicEden).length) > fromEden);
  const edenResult = MetadataValidator.validateFileSize(JSON.stringify([magicEden]));
  assert.equal(statedWeight(largestNote(edenResult).message), fromEden);

  const gamma = { file: '1.png', meta: { name: 'One', attributes: [{ trait_type: 'Hat', value: 'cap' }] } };
  const gammaKit = kitTag5ScriptBytes(normalizeCollection([gamma])[0]);
  const gammaResult = MetadataValidator.validateFileSize(JSON.stringify([gamma]));
  assert.equal(statedWeight(largestNote(gammaResult).message), gammaKit);
  assert.notEqual(gammaKit, chunkedTagScriptBytes(encodeCbor(gamma).length));

  const rows = Array.from({ length: 10 }, (_, i) => ({
    id: `${(i + 1).toString(16).padStart(64, '0')}i0`,
    name: 'Puppet',
    attributes: [{ trait_type: 'Hat', value: i === 9 ? 'brimstone' : 'cap' }],
  }));
  const asLoaded = normalizeCollection(rows);
  assert.equal(asLoaded[9].n, 10);
  const onPage = kitTag5ScriptBytes(asLoaded[9]);
  const alone = kitTag5ScriptBytes(normalizeCollection([rows[9]])[0]);
  assert.notEqual(onPage, alone);
  const paged = MetadataValidator.validateFileSize(JSON.stringify(rows));
  const note = largestNote(paged);
  assert.match(note.message, /item #9/);
  assert.equal(statedWeight(note.message), onPage);
});

test('item weight thresholds follow the kit Tag 5 object', () => {
  function inkItem(len) {
    return {
      n: 1,
      name: 'Ord Puppets #1',
      id: `${'b'.repeat(64)}i0`,
      t: {
        background: 'FUDenza',
        clothe: 'monk',
        notes: 'intellect',
        hand: 'fiat',
        body: 'bera',
        extra: 'ciggy',
        face: 'uwu',
        hat: 'x'.repeat(len),
      },
      score: 157.6508,
    };
  }
  function edenItem(len) {
    return {
      id: `${'c'.repeat(64)}i0`,
      meta: { name: 'Ord Puppets #1', attributes: [{ trait_type: 'hat', value: 'x'.repeat(len) }] },
    };
  }
  function weights(item) {
    return {
      raw: chunkedTagScriptBytes(encodeCbor(item).length),
      kit: kitTag5ScriptBytes(normalizeCollection([item])[0]),
    };
  }
  function smallest(make, pred) {
    let lo = 0;
    let hi = 420_000;
    let found = null;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (pred(weights(make(mid)))) {
        found = mid;
        hi = mid - 1;
      } else lo = mid + 1;
    }
    assert.notEqual(found, null);
    return found;
  }

  const warnLen = smallest(inkItem, (row) => row.kit > 390_000);
  const warn = weights(inkItem(warnLen));
  assert.ok(warn.raw <= 390_000 && warn.kit > 390_000 && warn.kit <= 400_000);
  const warned = MetadataValidator.validateComplete(JSON.stringify([inkItem(warnLen)]));
  assert.equal(warned.valid, true);
  const warnRow = warned.warnings.find((row) => row.field === 'fileSize' && row.severity !== 'info');
  assert.equal(statedWeight(warnRow.message), warn.kit);
  assert.match(warnRow.message, /390,000 weight units should be safe/);
  assert.equal(statedWeight(largestNote(warned).message), warn.kit);

  const failLen = smallest(inkItem, (row) => row.kit > 400_000);
  const fail = weights(inkItem(failLen));
  assert.ok(fail.raw <= 400_000 && fail.kit > 400_000);
  const failed = MetadataValidator.validateComplete(JSON.stringify([inkItem(failLen)]));
  assert.equal(failed.valid, false);
  const failRow = failed.errors.find((row) => row.field === 'fileSize' && row.severity === 'critical');
  assert.equal(statedWeight(failRow.message), fail.kit);
  assert.match(failRow.message, /400,000 weight-unit cap/);

  const rawOver = smallest(edenItem, (row) => row.raw > 400_000);
  const underKit = weights(edenItem(rawOver));
  assert.ok(underKit.raw > 400_000 && underKit.kit <= 400_000);
  const kept = MetadataValidator.validateComplete(JSON.stringify([edenItem(rawOver)]));
  assert.equal(kept.errors.filter((row) => row.field === 'fileSize').length, 0);
  assert.equal(statedWeight(largestNote(kept).message), underKit.kit);
});
