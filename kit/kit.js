import { rankByScore, standardScores, tierCounts, tierFor } from '../assets/rarity.js';
import { encodeKitTag5, encodeKitTag5Choice, tag5Plan, toHex } from './cbor.js';
import { formatTag5Validation, validateTag5 } from './tag5Validator.js';
import { csvToItems, itemsToCsv, parseMetadataCSV } from './metadataCsv.js';
import { MetadataValidator } from './metadataValidator.js';
import { isGammaOnChain, isInkItem, itemLabel, normalizeCollection, partitionByInscriptionId, sameItems, toIdList, toMagicEden, toUnisatInscriptions, toUnisatMeta } from './convert.js';
import { decodeParentTag3Hex, isValidInscriptionId, parentTag3Hex, parseInscriptionId } from './parentInscription.js';
import { checkDelegateOnline, decodeDelegateTag11Hex, delegateTag11Hex } from './delegateInscription.js';
import { appendStatus } from './statusLines.js';

const $ = (s) => document.querySelector(s);
let items = [];
let rawText = '';
let sortKey = 'rank';
let sortDir = 1;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function download(name, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function setStatus(msg) {
  appendStatus($('#status'), (tag) => document.createElement(tag), msg);
}

function traitText(value, depth = 0) {
  if (value == null) return '';
  if (typeof value !== 'object') return String(value);
  if (depth >= 3) return '…';
  if (Array.isArray(value)) return value.map((item) => traitText(item, depth + 1)).filter(Boolean).join(', ');
  return Object.entries(value).map(([key, nested]) => `${key}: ${traitText(nested, depth + 1)}`).join(' · ');
}

function shownName(item) {
  const label = itemLabel(item);
  if (item?.file && item.name && label !== item.name) return `${label} · ${item.name}`;
  return label;
}

function syncExports() {
  const ready = items.some((item) => isValidInscriptionId(item.id));
  const reason = items.length && !ready ? 'These rows have no inscription id yet.' : '';
  $('#toIds').disabled = !ready;
  $('#toInscriptions').disabled = !ready;
  $('#toIds').title = reason;
  $('#toInscriptions').title = reason;
  $('#toMeta').disabled = items.length === 0;
}

function leftOutStatus(file) {
  const dropped = partitionByInscriptionId(items).dropped;
  if (!dropped.length) return;
  const lines = dropped.map((row) => `#${row.index} ${row.id || '(blank)'}: ${row.reason}`);
  setStatus(`Left out of ${file}:\n${lines.join('\n')}`);
}

function rankedRows() {
  const copy = items.map((i) => ({ ...i, t: { ...(i.t || {}) } }));
  standardScores(copy);
  const ranks = rankByScore(copy);
  return copy.map((i) => {
    const rank = ranks.get(i.id);
    const tier = rank == null ? null : tierFor(rank, copy.length);
    return { ...i, rank, tier: tier ? tier[0] : '', tierLabel: tier ? tier[2] : '' };
  });
}

function renderValidation(text, data) {
  const result = MetadataValidator.validateComplete(text);
  const stats = result.stats;
  const lines = [result.summary];
  if (stats) {
    lines.push(`${stats.totalItems} items, ${stats.traitCategories} trait keys, ${stats.missingIds} missing ids, ${stats.duplicateIds} duplicate ids, ${stats.badIds} bad inscription ids.`);
    if (stats.traitKeys.length) lines.push(`Keys: ${stats.traitKeys.join(', ')}`);
  }
  $('#summary').textContent = lines.join('\n');
  const notes = result.warnings.filter((row) => row.severity === 'info');
  const warns = result.warnings.filter((row) => row.severity !== 'info');
  const rows = [...notes, ...warns, ...result.errors].slice(0, 80);
  $('#issues').innerHTML = rows.map((row) => {
    if (row.severity === 'info') return `<li class="info">${esc(row.message)}</li>`;
    return `<li class="${row.severity || 'warn'}">${esc(row.field)}${row.index != null ? ` #${row.index}` : ''}: ${esc(row.message)}</li>`;
  }).join('') || '<li>No item issues.</li>';
  if (Array.isArray(data)) renderRarity();
}

function renderRarity() {
  let rows = rankedRows().filter((r) => r.rank != null);
  rows.sort((a, b) => {
    const av = a[sortKey];
    const bv = b[sortKey];
    if (av === bv) return (a.n - b.n) * sortDir;
    return (av > bv ? 1 : -1) * sortDir;
  });
  const counts = tierCounts(rows.map((r) => r.rank), rows.length || 1);
  $('#tiers').innerHTML = Object.entries(counts).map(([name, n]) => `<span class="${name}"><i></i>${esc(name)} ${n}</span>`).join('');
  $('#table').innerHTML = rows.slice(0, 200).map((r) => `<tr data-n="${r.n}"><td>${r.rank}</td><td>${r.score ?? ''}</td><td><span class="chip" data-tier="${esc(r.tier)}">${esc(r.tierLabel)}</span></td><td>${esc(r.n)}</td><td>${esc(shownName(r))}</td><td>${esc(Object.entries(r.t).map(([k, v]) => `${k}: ${traitText(v)}`).join(' · '))}</td></tr>`).join('');
  const dist = {};
  for (const row of rows) {
    for (const [k, v] of Object.entries(row.t || {})) {
      const text = traitText(v);
      dist[k] ??= {};
      dist[k][text] = (dist[k][text] || 0) + 1;
    }
  }
  $('#dist').innerHTML = Object.keys(dist).map((k) => {
    const values = Object.entries(dist[k]).sort((a, b) => a[1] - b[1] || String(a[0]).localeCompare(String(b[0])));
    return `<details><summary>${esc(k)}</summary><ul>${values.slice(0, 12).map(([v, n]) => `<li>${esc(v)} <span>${n}</span></li>`).join('')}</ul></details>`;
  }).join('');
  $('#cborPick').innerHTML = rows.slice(0, 300).map((r) => `<option value="${r.n}">#${r.n} ${esc(shownName(r))}</option>`).join('');
}

function loadText(text) {
  rawText = text;
  const trimmed = text.trim();
  try {
    if (!trimmed) {
      items = [];
      setStatus('Empty file.');
      return;
    }
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      const data = JSON.parse(trimmed);
      items = normalizeCollection(data);
      renderValidation(trimmed, data);
      if (isGammaOnChain(data)) setStatus(`Loaded ${items.length} items from Gamma on-chain JSON. These rows have no inscription id yet.`);
      else setStatus(`Loaded ${items.length} items from JSON.`);
      return;
    }
    const header = trimmed.split(/\r?\n/, 1)[0].toLowerCase();
    if (header.includes('layer_name') && header.includes('trait_name')) {
      const parsed = parseMetadataCSV(trimmed);
      setStatus(parsed.errors.join('\n') || `Layer CSV: ${parsed.totalTraits} traits in ${parsed.layers.length} layers.`);
      $('#summary').textContent = parsed.errors.length ? parsed.errors.join('\n') : `${parsed.layers.length} layers.`;
      $('#issues').innerHTML = '';
      items = [];
      return;
    }
    items = csvToItems(trimmed);
    renderValidation(JSON.stringify(toMagicEden(items)), toMagicEden(items));
    setStatus(`Loaded ${items.length} items from CSV.`);
  } finally {
    syncExports();
  }
}

$('#file').addEventListener('change', async (ev) => {
  const file = ev.target.files && ev.target.files[0];
  if (!file) return;
  loadText(await file.text());
});

$('#paste').addEventListener('click', () => {
  try { loadText($('#raw').value); } catch (err) { setStatus(err.message); }
});

$('#opium').addEventListener('click', async () => {
  setStatus('Loading OPIUM…');
  const res = await fetch('/data/opium.json');
  if (!res.ok) { setStatus('Could not load OPIUM.'); return; }
  const text = await res.text();
  $('#raw').value = '';
  loadText(text);
});

$('#toCsv').addEventListener('click', () => {
  if (!items.length) return setStatus('Load a collection first.');
  download('collection.csv', itemsToCsv(items), 'text/csv');
});

$('#toJson').addEventListener('click', () => {
  if (!items.length) return setStatus('Load a collection first.');
  const asInk = items.some(isInkItem) || items.some((i) => i.score != null || i.n != null);
  download('collection.json', JSON.stringify(asInk ? items : toMagicEden(items)), 'application/json');
});

$('#round').addEventListener('click', () => {
  if (!items.length) return setStatus('Load a collection first.');
  const back = csvToItems(itemsToCsv(items));
  const ok = sameItems(items, back);
  $('#roundOut').textContent = ok ? 'JSON → CSV → JSON matched.' : 'Round trip changed an item.';
});

$('#toIds').addEventListener('click', () => {
  const text = toIdList(items);
  if (!text) return setStatus('These rows have no inscription id yet. id-based exports are disabled for those rows.');
  download('ids.txt', text, 'text/plain');
  leftOutStatus('ids.txt');
});

$('#toInscriptions').addEventListener('click', () => {
  const rows = toUnisatInscriptions(items);
  if (!rows.length) return setStatus('These rows have no inscription id yet. id-based exports are disabled for those rows.');
  download('inscriptions.json', JSON.stringify(rows), 'application/json');
  leftOutStatus('inscriptions.json');
});

$('#toMeta').addEventListener('click', () => {
  if (!items.length) return setStatus('Load a collection first.');
  download('meta.json', `${JSON.stringify(toUnisatMeta(), null, 2)}\n`, 'application/json');
});

document.querySelectorAll('th[data-k]').forEach((th) => {
  th.addEventListener('click', () => {
    const key = th.dataset.k;
    sortDir = sortKey === key ? -sortDir : 1;
    sortKey = key;
    if (items.length) renderRarity();
  });
});

function tag5Options() {
  const shape = document.querySelector('input[name="tag5Shape"]:checked')?.value === 'attributes' ? 'attributes' : 'map';
  return { shape, includeName: Boolean($('#tag5IncludeName')?.checked) };
}

function tag5BytesForItem(item) {
  const options = tag5Options();
  if (options.shape === 'attributes') return encodeKitTag5(item);
  return encodeKitTag5Choice(item, options);
}

function formatChunkPlan(bytes) {
  const plan = tag5Plan(bytes);
  const lines = [
    toHex(plan.bytes),
    `${plan.byteLength} bytes, ${plan.scriptBytes} script bytes, about ${plan.addedVbytes} added vbytes.`,
    `${plan.chunks.length} Tag 5 chunk${plan.chunks.length === 1 ? '' : 's'}. Each chunk is at most 520 bytes and is preceded by its own tag 5 push.`,
  ];
  plan.chunks.forEach((chunk, index) => {
    lines.push(`Chunk ${index + 1} of ${plan.chunks.length} (${chunk.length} bytes)`);
    lines.push('OP_PUSH 05');
    lines.push(`OP_PUSH ${toHex(chunk)}`);
  });
  return lines.join('\n');
}

$('#cborShow').addEventListener('click', () => {
  const n = Number($('#cborPick').value);
  const item = rankedRows().find((r) => r.n === n);
  if (!item) return;
  const bytes = tag5BytesForItem(item);
  $('#cborOut').textContent = formatChunkPlan(bytes);
});

$('#cborAll').addEventListener('click', () => {
  if (!items.length) return;
  const map = {};
  for (const item of rankedRows()) {
    map[item.id || String(item.n)] = toHex(tag5BytesForItem(item));
  }
  download('cbor-tag5.json', JSON.stringify(map), 'application/json');
});

$('#tag5Validate').addEventListener('click', () => {
  const result = validateTag5($('#tag5Hex').value);
  $('#tag5ValidateOut').textContent = formatTag5Validation(result);
});

$('#parentEncode').addEventListener('click', () => {
  const id = $('#parentId').value.trim();
  if (!isValidInscriptionId(id)) { $('#parentOut').textContent = 'That is not an inscription id.'; return; }
  const parsed = parseInscriptionId(id);
  $('#parentOut').textContent = `${parsed.txid}i${parsed.index}\n${parentTag3Hex(id)}`;
});

$('#parentDecode').addEventListener('click', () => {
  try { $('#parentOut').textContent = decodeParentTag3Hex($('#parentHex').value); }
  catch (err) { $('#parentOut').textContent = err.message; }
});

$('#delegateEncode').addEventListener('click', () => {
  const id = $('#delegateId').value.trim();
  if (!isValidInscriptionId(id)) { $('#delegateOut').textContent = 'That is not an inscription id.'; return; }
  const parsed = parseInscriptionId(id);
  $('#delegateOut').textContent = `${parsed.txid}i${parsed.index}\n${delegateTag11Hex(id)}`;
});

$('#delegateDecode').addEventListener('click', () => {
  try { $('#delegateOut').textContent = decodeDelegateTag11Hex($('#delegateHex').value); }
  catch (err) { $('#delegateOut').textContent = err.message; }
});

$('#delegateCheck').addEventListener('click', async () => {
  const id = $('#delegateId').value.trim();
  if (!isValidInscriptionId(id)) { $('#delegateOut').textContent = 'That is not an inscription id.'; return; }
  $('#delegateOut').textContent = 'Checking ordinals.com…';
  try {
    const result = await checkDelegateOnline(id);
    $('#delegateOut').textContent = result.message;
  } catch (err) {
    $('#delegateOut').textContent = err.message || String(err);
  }
});

$('#table').addEventListener('click', (ev) => {
  const tr = ev.target.closest('tr');
  if (!tr) return;
  $('#cborPick').value = tr.dataset.n;
});
