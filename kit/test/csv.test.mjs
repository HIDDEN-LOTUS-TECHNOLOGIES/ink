import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { encodeKitTag5Choice, toHex } from '../cbor.js';
import { csvToItems, generateMetadataCSV, INK_CSV_V2_MARKER, itemsToCsv, itemsToMagicEden, parseMetadataCSV } from '../metadataCsv.js';
import { normalizeCollection, sameItems, THUMB_KEYS } from '../convert.js';

function load(name) {
  return JSON.parse(readFileSync(new URL(`../../data/${name}.json`, import.meta.url), 'utf8'));
}

function fixture(name) {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

test('layer CSV parses and generates', () => {
  const csv = 'layer_name,trait_name,inscription_id,rarity\nBackground,Blue Sky,,25\nCharacter,Hero,,50\n';
  const parsed = parseMetadataCSV(csv);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.totalTraits, 2);
  assert.equal(parsed.layers[0].name, 'Background');
  const again = parseMetadataCSV(generateMetadataCSV(parsed.layers));
  assert.equal(again.rows[1].traitName, 'Hero');
  assert.equal(again.rows[1].rarity, 50);
});

test('collection JSON CSV JSON keeps ink fields', () => {
  const items = normalizeCollection([
    { n: 1, name: 'Piece, "one"', id: `${'a'.repeat(64)}i0`, t: { Hat: 'cap', Note: 'a,b' }, score: 1.25 },
    { n: 2, name: 'Two', id: `${'b'.repeat(64)}i0`, t: { Hat: 'none' }, score: 2 },
  ]);
  const back = csvToItems(itemsToCsv(items));
  assert.equal(sameItems(items, back), true);
});

test('thumbnail urls survive the csv round trip and stay off the trait map', () => {
  const items = normalizeCollection([
    {
      id: `${'a'.repeat(64)}i0`,
      meta: {
        name: 'One',
        high_res_img_url: 'https://cdn.example/hi.png',
        collection_page_img_url: 'https://cdn.example/page.png',
        attributes: [{ trait_type: 'Hat', value: 'cap' }],
      },
    },
    {
      id: `${'b'.repeat(64)}i0`,
      name: 'Two',
      n: 2,
      high_res_img_url: 'https://cdn.example/two.png',
      attributes: [{ trait_type: 'Hat', value: 'none' }],
    },
  ]);
  const back = csvToItems(itemsToCsv(items));
  assert.equal(sameItems(items, back), true);
  assert.equal(back[0].high_res_img_url, 'https://cdn.example/hi.png');
  assert.equal(back[0].collection_page_img_url, 'https://cdn.example/page.png');
  assert.equal(back[0].t.high_res_img_url, undefined);
  assert.equal(back[0].t.collection_page_img_url, undefined);
  assert.equal(back[1].high_res_img_url, 'https://cdn.example/two.png');
  const me = itemsToMagicEden(items);
  assert.equal(me[0].meta.high_res_img_url, 'https://cdn.example/hi.png');
  assert.equal(me[0].meta.collection_page_img_url, 'https://cdn.example/page.png');
  assert.equal(me[1].meta.high_res_img_url, 'https://cdn.example/two.png');
});

test('FUN parent JSON CSV JSON stays Tag 5 byte-identical at 418 bytes', () => {
  const items = normalizeCollection(load('fun'));
  const parent = items.find((item) => item.n === 0);
  const csv = itemsToCsv(items);
  assert.match(csv, /"\{""ASSISTANCE"":/);
  assert.doesNotMatch(csv, /\[object Object\]/);
  const back = csvToItems(csv);
  assert.equal(sameItems(items, back), true);
  const restored = back.find((item) => item.n === 0);
  assert.deepEqual(restored.t.CREW, parent.t.CREW);
  const hex = toHex(encodeKitTag5Choice(restored, { shape: 'map' }));
  const onchain = fixture('fun-parent-tag5.hex').trim();
  assert.equal(hex, onchain);
  assert.equal(hex.length / 2, 418);
});

test('a broken nested CREW cell makes the round-trip check report a mismatch', () => {
  const items = normalizeCollection(load('fun'));
  const csv = itemsToCsv(items).replace(/"\{""ASSISTANCE"":.*?\}"/, '[object Object]');
  assert.match(csv, /\[object Object\]/);
  const back = csvToItems(csv);
  assert.equal(sameItems(items, back), false);
  const parent = back.find((item) => item.n === 0);
  assert.equal(parent.t.CREW, '[object Object]');
  assert.notEqual(toHex(encodeKitTag5Choice(parent, { shape: 'map' })).length / 2, 418);
});

test('fosterz CSV stays byte-identical to the flat-collection export', () => {
  const items = normalizeCollection(load('fosterz'));
  assert.equal(itemsToCsv(items), `${INK_CSV_V2_MARKER}\n${fixture('fosterz-flat.csv')}`);
});

function typedRoundTrip(traits) {
  const items = normalizeCollection([
    { n: 1, name: 'Typed', id: `${'a'.repeat(64)}i0`, t: traits, score: 1 },
  ]);
  const csv = itemsToCsv(items);
  const back = csvToItems(csv);
  return { items, csv, back };
}

test('JSON-looking strings round-trip as strings', () => {
  for (const value of ['{}', '[1]', '123', 'true']) {
    const { items, csv, back } = typedRoundTrip({ Note: value });
    assert.equal(typeof back[0].t.Note, 'string', value);
    assert.equal(back[0].t.Note, value);
    assert.equal(sameItems(items, back), true, value);
    assert.match(csv, new RegExp(`s:${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  }
});

test('nested objects round-trip as objects', () => {
  const crew = { ASSISTANCE: ['A', 'B'], MAKEUP: { lead: 'C' } };
  const { items, back } = typedRoundTrip({ CREW: crew, MODELS: 100, OK: true, EMPTY: null });
  assert.deepEqual(back[0].t.CREW, crew);
  assert.equal(back[0].t.MODELS, 100);
  assert.equal(back[0].t.OK, true);
  assert.equal(back[0].t.EMPTY, null);
  assert.equal(sameItems(items, back), true);
});

test('round-trip compare is type-aware', () => {
  const id = `${'a'.repeat(64)}i0`;
  const asString = normalizeCollection([{ n: 1, name: 'One', id, t: { Note: '123' } }]);
  const asNumber = normalizeCollection([{ n: 1, name: 'One', id, t: { Note: 123 } }]);
  const asObject = normalizeCollection([{ n: 1, name: 'One', id, t: { Note: {} } }]);
  const asJsonString = normalizeCollection([{ n: 1, name: 'One', id, t: { Note: '{}' } }]);
  assert.equal(sameItems(asString, asNumber), false);
  assert.equal(sameItems(asObject, asJsonString), false);
  assert.equal(sameItems(asString, csvToItems(itemsToCsv(asString))), true);
  assert.equal(sameItems(asNumber, csvToItems(itemsToCsv(asNumber))), true);
});

test('kit page documents the trait CSV type prefixes', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /#ink-csv v2/);
  assert.match(html, /s:/);
  assert.match(html, /n:/);
  assert.match(html, /b:true/);
  assert.match(html, /null:/);
  assert.match(html, /JSON to CSV to JSON compares those types/);
  assert.match(html, /^<!doctype html>\n<html lang="en">\n<head>\n<meta http-equiv="Content-Security-Policy"/);
});

test('legacy CSV values that look like prefixes import unchanged', () => {
  const id = `${'a'.repeat(64)}i0`;
  const csv = `id,name,Hat,Flag\n${id},One,s:tar,b:true\n`;
  const items = csvToItems(csv);
  assert.equal(items[0].t.Hat, 's:tar');
  assert.equal(items[0].t.Flag, 'b:true');
  assert.equal(typeof items[0].t.Flag, 'string');
});

test('marked v2 CSV decodes type prefixes', () => {
  const id = `${'a'.repeat(64)}i0`;
  const csv = `${INK_CSV_V2_MARKER}\nid,name,Hat,Flag,Count,Note\n${id},One,s:tar,b:true,n:7,s:123\n`;
  const items = csvToItems(csv);
  assert.equal(items[0].t.Hat, 'tar');
  assert.equal(items[0].t.Flag, true);
  assert.equal(items[0].t.Count, 7);
  assert.equal(items[0].t.Note, '123');
});

test('padded comma and semicolon marker rows import as v2', () => {
  const id = `${'a'.repeat(64)}i0`;
  for (const marker of [`${INK_CSV_V2_MARKER},,,,,,,,`, `${INK_CSV_V2_MARKER};;;;`]) {
    const csv = `${marker}\nid,name,Hat,Flag\n${id},One,s:tar,b:true\n`;
    const items = csvToItems(csv);
    assert.equal(items[0].t.Hat, 'tar', marker);
    assert.equal(items[0].t.Flag, true, marker);
  }
  const bom = csvToItems(`\uFEFF${INK_CSV_V2_MARKER},,,\nid,name,Hat\n${id},One,s:tar\n`);
  assert.equal(bom[0].t.Hat, 'tar');
});

test('an unsupported INK CSV version is rejected', () => {
  const id = `${'a'.repeat(64)}i0`;
  assert.throws(
    () => csvToItems(`#ink-csv v3\nid,name,Hat\n${id},One,cap\n`),
    /unsupported INK CSV version v3/,
  );
});

test('a leading-space prefix string round-trips exactly', () => {
  const { items, csv, back } = typedRoundTrip({ Note: ' s:tar' });
  assert.match(csv, /s: s:tar/);
  assert.equal(back[0].t.Note, ' s:tar');
  assert.equal(sameItems(items, back), true);
});

function baseCsvToItems(csv) {
  const parseCSVLine = (line) => {
    const result = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (inQuotes && line[i + 1] === '"') { current += '"'; i += 1; }
        else inQuotes = !inQuotes;
      } else if (char === ',' && !inQuotes) {
        result.push(current.trim());
        current = '';
      } else current += char;
    }
    result.push(current.trim());
    return result;
  };
  const parseTraitCell = (cell) => {
    const text = String(cell ?? '');
    const trimmed = text.trim();
    const objectSyntax = trimmed.startsWith('{') && trimmed.endsWith('}');
    const arraySyntax = trimmed.startsWith('[') && trimmed.endsWith(']');
    if (!objectSyntax && !arraySyntax) return cell;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      return cell;
    }
    return cell;
  };
  const reserved = new Set(['id', 'name', 'n', 'score', ...THUMB_KEYS]);
  const lines = String(csv || '').split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return [];
  const header = parseCSVLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cells = parseCSVLine(line);
    const rec = {};
    header.forEach((key, i) => { rec[key] = cells[i] ?? ''; });
    const t = {};
    for (const key of header) {
      if (reserved.has(key.toLowerCase())) continue;
      if (rec[key] !== '') t[key] = parseTraitCell(rec[key]);
    }
    const item = { id: rec.id || rec.ID || '', name: rec.name || rec.Name || '', t };
    const n = rec.n ?? rec.N;
    if (n !== '' && n != null) item.n = Number(n);
    const score = rec.score ?? rec.Score;
    if (score !== '' && score != null) item.score = Number(score);
    for (const key of THUMB_KEYS) {
      const headerKey = header.find((h) => h.toLowerCase() === key);
      if (headerKey && rec[headerKey] !== '') item[key] = rec[headerKey];
    }
    return item;
  });
}

function baseItemsToCsv(items) {
  const csvCell = (value) => {
    const s = String(value ?? '');
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const csvTraitValue = (value) => (value && typeof value === 'object' ? JSON.stringify(value) : value);
  const keys = [];
  const seen = new Set();
  for (const item of items) {
    for (const k of Object.keys(item.t || {})) {
      if (!seen.has(k)) { seen.add(k); keys.push(k); }
    }
  }
  const thumbKeys = THUMB_KEYS.filter((key) => items.some((item) => item[key] != null && item[key] !== ''));
  const header = ['id', 'name', 'n', 'score', ...thumbKeys, ...keys.filter((key) => !thumbKeys.includes(key))];
  const lines = [header.map(csvCell).join(',')];
  for (const item of items) {
    const row = [item.id || '', item.name || '', item.n ?? '', item.score ?? ''];
    for (const k of thumbKeys) row.push(item[k] ?? '');
    for (const k of keys) {
      if (thumbKeys.includes(k)) continue;
      row.push(item.t && k in item.t ? csvTraitValue(item.t[k]) : '');
    }
    lines.push(row.map(csvCell).join(','));
  }
  return lines.join('\n');
}

test('bundled data imports identically to base', () => {
  for (const name of ['opium', 'fun', 'fosterz', 'orphanz', 'ordies', 'boardinals']) {
    const items = normalizeCollection(load(name));
    const unmarked = baseItemsToCsv(items);
    assert.deepEqual(csvToItems(unmarked), baseCsvToItems(unmarked), name);
  }
  assert.deepEqual(csvToItems(fixture('fosterz-flat.csv')), baseCsvToItems(fixture('fosterz-flat.csv')));
});
