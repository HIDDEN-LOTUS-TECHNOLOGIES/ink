import { applyScrollRegion } from '../estimate/scrollRegion.js';
import {
  COLLECTION_CHECK_CAP,
  collectionChildIds,
  createLimiter,
  parseChildList,
  parsePastedId,
  resultsToCsv,
} from './check.js';
import { createClickLock, createProvenanceSession } from './session.js';

const FUN_PARENT = 'b1ef66c2d1a047cbaa6260b74daac43813924378fe08ef8545da4cb79e8fcf00i0';
const FUN_CHILD = 'ab924ff229beca227bf40221faf492a20b5e2ee4f084524c84a5f98b80fe527fi0';
const OPIUM_ITEM = '847e537a98138652ecc7121b87fd13a1c057bcb38812bbf4c885a3e10dc0d2dci0';

const $ = (s) => document.querySelector(s);
const limiter = createLimiter(4);
const clickLock = createClickLock();
const session = createProvenanceSession({
  limiter,
  onProgress: (progress) => {
    setStatus(progress.message, Boolean(progress.error));
  },
});

let lastResult = null;
let collections = [];
let collectionIds = [];
let collectionName = '';

function h(tag, attrs, text) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  }
  if (text != null) node.textContent = text;
  return node;
}

function setStatus(message, isError) {
  const node = $('#status');
  node.textContent = message;
  node.classList.toggle('error', Boolean(isError));
}

function formatNum(n) {
  return Number.isFinite(n) ? n.toLocaleString('en-US') : '';
}

function download(name, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function setRunButtons(disabled) {
  $('#go').disabled = disabled;
  $('#sampleFun').disabled = disabled;
  $('#sampleOpium').disabled = disabled;
  $('#checkAll').disabled = disabled || $('#checkAll').hidden;
}

function factTable(record) {
  const rows = [
    ['Id', record.id],
    ['Number', formatNum(record.number)],
    ['Content type', record.contentType || 'unknown'],
    ['Address', record.address || 'none'],
  ];
  const table = h('table');
  const body = h('tbody');
  for (const [label, value] of rows) {
    const tr = h('tr');
    tr.append(h('th', { scope: 'row' }, label), h('td', null, value));
    body.append(tr);
  }
  table.append(body);
  return table;
}

function countsList(result) {
  const list = h('ul', { class: 'counts' });
  const items = [
    ['Live children on ordinals.com', result.counts.liveChildren],
    ['Supplied ids', result.counts.supplied],
    ['Checked', result.counts.checked],
    ['Failed or skipped', result.counts.failed],
    ['Recognized', result.counts.recognized],
    ['Different parent', result.counts.different],
    ['No parent', result.counts.none],
    ['Not found', result.counts.missing],
    ['Bad id', result.counts.bad],
    ['Fetch error', result.counts.error],
    ['Skipped', result.counts.skipped],
    ['Extra children', result.counts.extra],
    ['Duplicate ids', result.counts.duplicates],
  ];
  for (const [label, value] of items) {
    list.append(h('li', null, `${label}: ${formatNum(value)}`));
  }
  return list;
}

function resultsTable(result) {
  const wrap = h('div', { class: 'tablewrap' });
  applyScrollRegion(wrap, 'Provenance results');
  const table = h('table');
  const head = h('thead');
  const hr = h('tr');
  for (const label of ['Id', 'Status', 'Number', 'Content type', 'Address', 'Why']) {
    hr.append(h('th', { scope: 'col' }, label));
  }
  head.append(hr);
  const body = h('tbody');
  for (const row of result.rows) {
    const tr = h('tr');
    const id = row.id || row.raw || '';
    tr.append(
      h('td', { class: 'id' }, id),
      h('td', { class: `status-${row.status}` }, row.duplicate ? `${row.label} · duplicate` : row.label),
      h('td', null, row.number == null ? '' : formatNum(row.number)),
      h('td', null, row.contentType || ''),
      h('td', null, row.address || ''),
      h('td', { class: 'why' }, row.reason || ''),
    );
    body.append(tr);
  }
  table.append(head, body);
  wrap.append(table);
  return wrap;
}

function render(result) {
  const out = $('#out');
  const parent = h('section');
  parent.append(h('h2', null, 'Parent'), factTable(result.parent.record));
  if (result.liveCapped) {
    parent.append(h('p', { class: 'error' }, `Stopped after ${result.livePages} children pages. The live list may be incomplete.`));
  } else {
    parent.append(h('p', { class: 'meta' }, `ordinals.com lists ${formatNum(result.liveChildren.length)} children across ${formatNum(result.livePages)} page${result.livePages === 1 ? '' : 's'}.`));
  }
  if (result.duplicates.length) {
    parent.append(h('p', { class: 'note' }, `Duplicate ids in the input: ${result.duplicates.join(', ')}`));
  }
  if (result.stopped) {
    parent.append(h('p', { class: 'error' }, result.stopReason || 'Stopped after ordinals.com rate limiting.'));
  }
  const summary = h('section');
  summary.append(h('h2', null, 'Summary'), countsList(result));
  const table = h('section');
  table.append(h('h2', null, 'Results'), resultsTable(result));
  out.replaceChildren(parent, summary, table);
}

function syncCheckAll() {
  const button = $('#checkAll');
  const total = collectionIds.length;
  if (total > COLLECTION_CHECK_CAP) {
    button.hidden = false;
    button.textContent = `Check all ${total}`;
    button.disabled = session.active;
  } else {
    button.hidden = true;
    button.disabled = true;
  }
}

async function loadCollections() {
  const res = await fetch('/data/collections.json');
  if (!res.ok) throw new Error('Could not read the collection list.');
  const list = await res.json();
  if (!Array.isArray(list)) throw new Error('Collection list is not a list.');
  collections = list.filter((row) => row && typeof row.slug === 'string' && /^[a-z0-9-]+$/.test(row.slug));
  const select = $('#collection');
  for (const row of collections) {
    const option = h('option', { value: row.slug }, row.name || row.slug);
    select.append(option);
  }
}

async function fillFromCollection(slug, { all = false } = {}) {
  const row = collections.find((item) => item.slug === slug);
  if (!row) return [];
  const res = await fetch(`/data/${row.slug}.json`);
  if (!res.ok) throw new Error(`Could not read ${row.slug} ids.`);
  const items = await res.json();
  const parent = parsePastedId($('#parentId').value);
  collectionIds = collectionChildIds(items, parent ? parent.id : '');
  collectionName = row.name || row.slug;
  const ids = session.sampleIds(collectionIds, all);
  $('#childIds').value = ids.join('\n');
  const parsed = parseChildList($('#childIds').value);
  if (!all && collectionIds.length > ids.length) {
    $('#collectionNote').textContent = `Loaded the first ${parsed.uniqueIds.length} of ${collectionIds.length} ids from the INK ${collectionName} file. Use Check all ${collectionIds.length} to check the rest. The live child count still comes from ordinals.com.`;
  } else {
    $('#collectionNote').textContent = `Loaded ${parsed.uniqueIds.length} ids from the INK ${collectionName} file. The live child count still comes from ordinals.com.`;
  }
  syncCheckAll();
  return ids;
}

async function runCheck() {
  lastResult = null;
  $('#csv').disabled = true;
  $('#out').replaceChildren();
  const parent = $('#parentId').value;
  const childrenText = $('#childIds').value;
  if (!parsePastedId(parent)) {
    setStatus('That is not a parent inscription id. Use 64 hex characters, i, and an index with no leading zeros, or an ordinals.com URL.', true);
    clickLock.release();
    setRunButtons(false);
    return;
  }
  setStatus('Checking provenance…', false);
  setRunButtons(true);
  document.body.setAttribute('aria-busy', 'true');
  try {
    const { result, status } = await session.run({ parent, childrenText });
    lastResult = result;
    render(result);
    $('#csv').disabled = false;
    setStatus(status.message, status.error);
  } catch (err) {
    if (err?.code === 'aborted') return;
    $('#out').replaceChildren();
    const message = err instanceof TypeError || err?.code === 'fetch' || err?.message === 'Failed to fetch'
      ? 'Could not reach ordinals.com.'
      : err.message;
    setStatus(message, true);
  } finally {
    if (!session.active) {
      clickLock.release();
      setRunButtons(false);
      document.body.removeAttribute('aria-busy');
      syncCheckAll();
    }
  }
}

$('#go').addEventListener('click', () => {
  if (!clickLock.acquire()) return;
  runCheck();
});

$('#csv').addEventListener('click', () => {
  if (!lastResult) return;
  download('provenance.csv', resultsToCsv(lastResult), 'text/csv');
});

$('#collection').addEventListener('change', async () => {
  const slug = $('#collection').value;
  collectionIds = [];
  collectionName = '';
  syncCheckAll();
  if (!slug) {
    $('#collectionNote').textContent = 'The collection file fills the child list. Recognized children still come from ordinals.com, including children that are not in the local file.';
    return;
  }
  try {
    await fillFromCollection(slug);
    setStatus($('#collectionNote').textContent, false);
  } catch (err) {
    setStatus(err.message || 'Could not load that collection.', true);
  }
});

$('#checkAll').addEventListener('click', async () => {
  if (!clickLock.acquire()) return;
  const slug = $('#collection').value;
  if (!slug || !collectionIds.length) {
    clickLock.release();
    return;
  }
  $('#childIds').value = collectionIds.join('\n');
  $('#collectionNote').textContent = `Checking all ${collectionIds.length} ids from the INK ${collectionName} file. The live child count still comes from ordinals.com.`;
  runCheck();
});

$('#childFile').addEventListener('change', async () => {
  const file = $('#childFile').files && $('#childFile').files[0];
  if (!file) return;
  try {
    const text = await file.text();
    $('#childIds').value = text;
    collectionIds = [];
    syncCheckAll();
    const parsed = parseChildList(text);
    setStatus(`Loaded ${parsed.tokens.length} tokens from ${file.name}.`, false);
  } catch {
    setStatus('Could not read that file.', true);
  }
});

$('#sampleFun').addEventListener('click', async () => {
  if (!clickLock.acquire()) return;
  setRunButtons(true);
  $('#parentId').value = FUN_PARENT;
  $('#collection').value = 'fun';
  try {
    await fillFromCollection('fun');
  } catch {
    $('#childIds').value = FUN_CHILD;
    collectionIds = [];
    syncCheckAll();
  }
  runCheck();
});

$('#sampleOpium').addEventListener('click', () => {
  if (!clickLock.acquire()) return;
  setRunButtons(true);
  $('#parentId').value = FUN_PARENT;
  $('#collection').value = '';
  collectionIds = [];
  syncCheckAll();
  $('#childIds').value = OPIUM_ITEM;
  runCheck();
});

syncCheckAll();
loadCollections().catch((err) => {
  setStatus(err.message || 'Could not read the collection list.', true);
});
