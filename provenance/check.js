// Pure provenance checks against ordinals.com recursive JSON.
// The recognized child list comes from paging /r/children, not from a local supply.

import { inscriptionIdProblem, parseCanonicalInscriptionId } from '../kit/inscriptionId.js';
import { parseInscriptionId } from '../lookup/inscriptionId.js';
import {
  childrenUrl,
  inscriptionUrl,
  parentsUrl,
  parseIdPage,
  parseInscription,
} from '../lookup/ordinals.js';

export const PAGE_CAP = 200;
export const MAX_IN_FLIGHT = 4;
export const COLLECTION_CHECK_CAP = 20;
export const RETRY_AFTER_CAP_MS = 60_000;
export const DEFAULT_RETRY_AFTER_MS = 2000;
export const RETRY_JITTER_MS = 250;
export const PROVENANCE_DOCS = 'https://docs.ordinals.com/inscriptions/provenance.html';

export const STATUS = {
  recognized: 'Recognized child',
  different: 'Different parent',
  none: 'No parent',
  missing: 'Not found',
  bad: 'Bad id',
  error: 'Fetch error',
  skipped: 'Skipped',
  extra: 'Extra child',
};

export const NO_PARENT_REASON =
  `ordinals.com lists no parents. A Tag 3 parent only counts if that parent was spent in the child's reveal, and a parent cannot be added later. See ${PROVENANCE_DOCS}`;

export function parsePastedId(raw) {
  return parseInscriptionId(raw);
}

export function splitIdTokens(text) {
  return String(text ?? '')
    .split(/[\s,;]+/)
    .map((token) => token.trim())
    .filter(Boolean);
}

export function parseChildList(text) {
  const tokens = splitIdTokens(text);
  const seen = new Map();
  const entries = [];
  const duplicates = [];
  const bad = [];

  for (const raw of tokens) {
    const parsed = parsePastedId(raw);
    if (!parsed) {
      const problem = inscriptionIdProblem(raw) || 'not an inscription id';
      const entry = { raw, id: '', status: 'bad', reason: problem, duplicate: false };
      entries.push(entry);
      bad.push(entry);
      continue;
    }
    const count = (seen.get(parsed.id) || 0) + 1;
    seen.set(parsed.id, count);
    const duplicate = count > 1;
    const entry = { raw, id: parsed.id, status: '', reason: '', duplicate };
    entries.push(entry);
    if (duplicate && !duplicates.includes(parsed.id)) duplicates.push(parsed.id);
  }

  const uniqueIds = [...seen.keys()];
  return { tokens, entries, uniqueIds, duplicates, bad };
}

export function collectionChildIds(items, parentId = '') {
  if (!Array.isArray(items)) throw new Error('Collection file is not a list.');
  const parent = parentId ? parseCanonicalInscriptionId(parentId)?.id || '' : '';
  const ids = [];
  for (const item of items) {
    const parsed = item && typeof item.id === 'string' ? parseCanonicalInscriptionId(item.id) : null;
    if (!parsed) continue;
    if (parent && parsed.id === parent) continue;
    ids.push(parsed.id);
  }
  return ids;
}

export function collectionCheckIds(ids, { all = false, cap = COLLECTION_CHECK_CAP } = {}) {
  const list = Array.isArray(ids) ? ids : [];
  if (all) return list.slice();
  const limit = Number.isInteger(cap) && cap > 0 ? cap : COLLECTION_CHECK_CAP;
  return list.slice(0, limit);
}

export function parseRetryAfter(value, now = Date.now()) {
  if (value == null || value === '') return 0;
  const text = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(text)) {
    return Math.min(RETRY_AFTER_CAP_MS, Math.max(0, Number(text) * 1000));
  }
  const date = Date.parse(text);
  if (Number.isNaN(date)) return 0;
  return Math.min(RETRY_AFTER_CAP_MS, Math.max(0, date - now));
}

export function retryWaitMs(value, { now = Date.now(), random = Math.random } = {}) {
  const parsed = parseRetryAfter(value, now);
  if (parsed > 0) return parsed;
  const jitter = Math.floor(Math.max(0, Math.min(1, Number(random()) || 0)) * RETRY_JITTER_MS);
  return DEFAULT_RETRY_AFTER_MS + jitter;
}

export function createLimiter(max = MAX_IN_FLIGHT) {
  let active = 0;
  let peak = 0;
  const waiting = [];

  async function run(fn) {
    if (active >= max) {
      await new Promise((resolve) => waiting.push(resolve));
    }
    active += 1;
    if (active > peak) peak = active;
    try {
      return await fn();
    } finally {
      active -= 1;
      const next = waiting.shift();
      if (next) next();
    }
  }

  return {
    run,
    get active() { return active; },
    get peak() { return peak; },
  };
}

export function createRequestGate(options = {}) {
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const onPause = options.onPause ?? (() => {});
  let paused = null;
  let resumed = false;
  let stopped = false;
  let stopReason = '';

  async function waitUntilOpen() {
    if (stopped) throw fail(stopReason || 'Stopped after ordinals.com rate limiting.', 'rate-limit');
    if (paused) await paused;
    if (stopped) throw fail(stopReason || 'Stopped after ordinals.com rate limiting.', 'rate-limit');
  }

  async function pause(ms) {
    if (stopped) return;
    if (resumed) {
      stop('ordinals.com is still rate limiting. Stopped after one retry.');
      return;
    }
    if (paused) {
      await paused;
      return;
    }
    const waitMs = Math.min(RETRY_AFTER_CAP_MS, Math.max(0, Number(ms) || 0));
    onPause(waitMs);
    paused = sleep(waitMs).then(() => {
      paused = null;
      resumed = true;
    });
    await paused;
  }

  function stop(reason) {
    stopped = true;
    stopReason = reason || 'Stopped after ordinals.com rate limiting.';
    paused = null;
  }

  return {
    waitUntilOpen,
    pause,
    stop,
    random: options.random ?? Math.random,
    get stopped() { return stopped; },
    get resumed() { return resumed; },
    get stopReason() { return stopReason; },
  };
}

function fail(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function headerValue(res, name) {
  if (!res || !res.headers) return '';
  if (typeof res.headers.get === 'function') return res.headers.get(name) || res.headers.get(name.toLowerCase()) || '';
  return res.headers[name] || res.headers[name.toLowerCase()] || '';
}

function isRateLimit(status) {
  return status === 429 || status === 503;
}

async function readBody(res) {
  if (typeof res.text === 'function') return res.text();
  if (typeof res.json === 'function') return JSON.stringify(await res.json());
  return '';
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw fail('The check was cancelled.', 'aborted');
}

export async function fetchJson(fetchImpl, url, label, options = {}) {
  const gate = options.gate;
  const signal = options.signal;
  throwIfAborted(signal);
  if (gate) await gate.waitUntilOpen();

  const once = async () => {
    throwIfAborted(signal);
    try {
      return await fetchImpl(url, signal ? { signal } : undefined);
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw fail('The check was cancelled.', 'aborted');
      throw fail(err?.message || `Could not reach ordinals.com for ${label}.`, 'fetch');
    }
  };

  let res = await once();
  let status = Number(res?.status) || 0;
  if (isRateLimit(status)) {
    if (!gate) throw fail(`ordinals.com returned ${status} for ${label}.`, 'rate-limit');
    await gate.pause(retryWaitMs(headerValue(res, 'Retry-After'), { random: gate.random }));
    if (gate.stopped) throw fail(gate.stopReason, 'rate-limit');
    await gate.waitUntilOpen();
    res = await once();
    status = Number(res?.status) || 0;
    if (isRateLimit(status)) {
      gate.stop('ordinals.com is still rate limiting. Stopped after one retry.');
      throw fail(gate.stopReason, 'rate-limit');
    }
  }

  if (status === 404) throw fail(`No ${label} with that id.`, 'not-found');
  const text = await readBody(res);
  if (status < 200 || status >= 300) throw fail(`ordinals.com returned ${status} for ${label}.`, 'http');
  try {
    return JSON.parse(text);
  } catch {
    throw fail(`ordinals.com did not return ${label} JSON.`, 'bad-json');
  }
}

export async function collectPagedIds(fetchImpl, urlForPage, options = {}) {
  const cap = Number.isInteger(options.cap) ? options.cap : PAGE_CAP;
  const limiter = options.limiter;
  const onPage = options.onPage;
  const gate = options.gate;
  const signal = options.signal;
  const ids = [];
  let pages = 0;

  for (let page = 0; page < cap; page += 1) {
    const url = urlForPage(page);
    const load = async () => {
      if (gate) await gate.waitUntilOpen();
      return fetchJson(fetchImpl, url, 'id page', { gate, signal });
    };
    const body = limiter ? await limiter.run(load) : await load();
    const parsed = parseIdPage(body);
    ids.push(...parsed.ids);
    pages = page + 1;
    if (onPage) onPage({ page, ids: parsed.ids, more: parsed.more, total: ids.length });
    if (!parsed.more) return { ids, pages, capped: false, more: false };
  }

  return { ids, pages, capped: true, more: true };
}

export function classifyChild({ parentId, childId, parents, inscriptionError, parentsError }) {
  if (inscriptionError?.code === 'aborted' || parentsError?.code === 'aborted') {
    return {
      id: childId,
      status: 'skipped',
      label: STATUS.skipped,
      reason: 'This lookup was cancelled.',
      parents: [],
    };
  }
  if (inscriptionError?.code === 'rate-limit' || parentsError?.code === 'rate-limit') {
    return {
      id: childId,
      status: 'error',
      label: STATUS.error,
      reason: (inscriptionError || parentsError).message || 'ordinals.com rate limited this lookup.',
      parents: [],
    };
  }
  if (inscriptionError?.code === 'not-found' || parentsError?.code === 'not-found') {
    return {
      id: childId,
      status: 'missing',
      label: STATUS.missing,
      reason: 'ordinals.com has no inscription with that id.',
      parents: [],
    };
  }
  if (inscriptionError || parentsError) {
    const err = inscriptionError || parentsError;
    return {
      id: childId,
      status: 'error',
      label: STATUS.error,
      reason: err.message || 'Could not read this inscription from ordinals.com.',
      parents: [],
    };
  }
  const parentIds = Array.isArray(parents) ? parents : [];
  if (parentIds.includes(parentId)) {
    return {
      id: childId,
      status: 'recognized',
      label: STATUS.recognized,
      reason: 'This parent is in the child\'s parents list on ordinals.com.',
      parents: parentIds,
    };
  }
  if (parentIds.length) {
    return {
      id: childId,
      status: 'different',
      label: STATUS.different,
      reason: `This inscription has parents, but not ${parentId}: ${parentIds.join(', ')}`,
      parents: parentIds,
    };
  }
  return {
    id: childId,
    status: 'none',
    label: STATUS.none,
    reason: NO_PARENT_REASON,
    parents: [],
  };
}

async function readInscription(fetchImpl, id, limiter, gate, signal) {
  try {
    if (gate) await gate.waitUntilOpen();
    const body = await limiter.run(() => fetchJson(fetchImpl, inscriptionUrl(id), 'inscription', { gate, signal }));
    return { record: parseInscription(body), error: null };
  } catch (err) {
    return { record: null, error: err };
  }
}

async function readParents(fetchImpl, id, limiter, cap, gate, signal) {
  try {
    if (gate) await gate.waitUntilOpen();
    const page = await collectPagedIds(fetchImpl, (n) => parentsUrl(id, n), { cap, limiter, gate, signal });
    return { ids: page.ids, capped: page.capped, error: null };
  } catch (err) {
    return { ids: [], capped: false, error: err };
  }
}

export function extraChildren(recognizedIds, suppliedIds) {
  const supplied = new Set(suppliedIds);
  return recognizedIds.filter((id) => !supplied.has(id));
}

export function summarize(result) {
  const counts = {
    recognized: 0,
    different: 0,
    none: 0,
    missing: 0,
    bad: 0,
    error: 0,
    skipped: 0,
    extra: result.extra.length,
    duplicates: result.duplicates.length,
    supplied: result.rows.filter((row) => row.status !== 'extra').length,
    liveChildren: result.liveChildren.length,
  };
  for (const row of result.rows) {
    if (row.status !== 'extra' && counts[row.status] != null) counts[row.status] += 1;
  }
  counts.checked = counts.recognized + counts.different + counts.none + counts.missing;
  counts.failed = counts.error + counts.skipped;
  return counts;
}

export function resultStatusMessage(result) {
  const counts = result.counts || summarize(result);
  const failed = counts.failed || 0;
  if (result.stopped || failed > 0) {
    const checked = counts.checked || 0;
    const total = (result.supplied || []).length;
    return {
      error: true,
      message: `Checked ${checked} of ${total} supplied ids. ${failed} failed or were skipped.`,
    };
  }
  return {
    error: false,
    message: `Checked ${counts.supplied} supplied ids against ${counts.liveChildren} children on ordinals.com.`,
  };
}

function csvCell(value) {
  const text = String(value ?? '');
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function resultsToCsv(result) {
  const header = ['id', 'status', 'reason', 'parents', 'number', 'content_type', 'address', 'duplicate'];
  const lines = [header.join(',')];
  for (const row of result.rows) {
    lines.push([
      csvCell(row.id || row.raw || ''),
      csvCell(row.label || row.status),
      csvCell(row.reason || ''),
      csvCell((row.parents || []).join(' ')),
      csvCell(row.number ?? ''),
      csvCell(row.contentType || ''),
      csvCell(row.address || ''),
      csvCell(row.duplicate ? 'yes' : ''),
    ].join(','));
  }
  return `${lines.join('\n')}\n`;
}

function skippedRow(childId, reason) {
  return {
    id: childId,
    status: 'skipped',
    label: STATUS.skipped,
    reason,
    parents: [],
  };
}

export async function checkProvenance(input, options = {}) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const cap = Number.isInteger(options.cap) ? options.cap : PAGE_CAP;
  const limiter = options.limiter ?? createLimiter(options.maxInFlight ?? MAX_IN_FLIGHT);
  const onProgress = options.onProgress ?? (() => {});
  const signal = options.signal;
  const gate = options.gate ?? createRequestGate({
    sleep: options.sleep,
    random: options.random,
    onPause: (ms) => {
      onProgress({
        phase: 'pause',
        message: `ordinals.com asked to wait ${Math.ceil(ms / 1000)}s. Pausing new lookups.`,
      });
    },
  });

  const parentParsed = parsePastedId(input.parent);
  if (!parentParsed) {
    throw fail('That is not a parent inscription id. Use 64 hex characters, i, and an index with no leading zeros, or an ordinals.com URL.', 'bad-id');
  }
  const parentId = parentParsed.id;
  const parsedChildren = parseChildList(input.childrenText ?? (input.children || []).join('\n'));
  if (!parsedChildren.uniqueIds.length && !parsedChildren.bad.length) {
    throw fail('Paste at least one child inscription id, or pick a collection.', 'no-children');
  }

  onProgress({ phase: 'parent', message: 'Reading the parent inscription…' });
  const parentRead = await readInscription(fetchImpl, parentId, limiter, gate, signal);
  if (parentRead.error) throw parentRead.error;

  onProgress({ phase: 'children', message: 'Paging through children on ordinals.com…' });
  let live;
  try {
    live = await collectPagedIds(fetchImpl, (n) => childrenUrl(parentId, n), {
      cap,
      limiter,
      gate,
      signal,
      onPage: ({ page, total }) => {
        onProgress({
          phase: 'children',
          message: `Reading children page ${page + 1}. ${total} ids so far.`,
          page,
          total,
        });
      },
    });
  } catch (err) {
    throw fail(err.message || 'Could not read the parent children list.', err.code || 'children');
  }

  const unique = parsedChildren.uniqueIds;
  const classified = new Map();
  let done = 0;
  await Promise.all(unique.map(async (childId) => {
    if (gate.stopped || signal?.aborted) {
      classified.set(childId, skippedRow(childId, gate.stopped ? gate.stopReason : 'This lookup was cancelled.'));
      return;
    }
    const [inscription, parents] = await Promise.all([
      readInscription(fetchImpl, childId, limiter, gate, signal),
      readParents(fetchImpl, childId, limiter, cap, gate, signal),
    ]);
    const rateLimited = inscription.error?.code === 'rate-limit' || parents.error?.code === 'rate-limit';
    if (!rateLimited && (gate.stopped || signal?.aborted) && (inscription.error || parents.error) && !inscription.record) {
      classified.set(childId, skippedRow(childId, gate.stopped ? gate.stopReason : 'This lookup was cancelled.'));
      return;
    }
    const row = classifyChild({
      parentId,
      childId,
      parents: parents.ids,
      inscriptionError: inscription.error,
      parentsError: parents.error,
    });
    if (inscription.record) {
      row.number = inscription.record.number;
      row.contentType = inscription.record.contentType;
      row.address = inscription.record.address;
    }
    classified.set(childId, row);
    done += 1;
    onProgress({
      phase: 'classify',
      message: `Checked ${done} of ${unique.length} children.`,
      done,
      total: unique.length,
    });
  }));

  const rows = [];
  for (const entry of parsedChildren.entries) {
    if (entry.status === 'bad') {
      rows.push({
        raw: entry.raw,
        id: '',
        status: 'bad',
        label: STATUS.bad,
        reason: entry.reason,
        parents: [],
        duplicate: false,
      });
      continue;
    }
    const base = classified.get(entry.id) || skippedRow(entry.id, 'This lookup was skipped.');
    const duplicate = entry.duplicate || parsedChildren.duplicates.includes(entry.id);
    if (entry.duplicate) {
      rows.push({
        ...base,
        duplicate: true,
        reason: `${base.reason} Duplicate id in the input.`,
      });
      continue;
    }
    rows.push({ ...base, duplicate });
  }

  const extra = extraChildren(live.ids, unique);
  for (const id of extra) {
    rows.push({
      id,
      status: 'extra',
      label: STATUS.extra,
      reason: 'ordinals.com lists this child under the parent, and it is not in the supplied list.',
      parents: [parentId],
      duplicate: false,
    });
  }

  const result = {
    parent: {
      id: parentId,
      record: parentRead.record,
    },
    liveChildren: live.ids,
    livePages: live.pages,
    liveCapped: live.capped,
    supplied: unique,
    duplicates: parsedChildren.duplicates,
    extra,
    rows,
    peakInFlight: limiter.peak,
    stopped: gate.stopped,
    stopReason: gate.stopReason,
  };
  result.counts = summarize(result);
  const status = resultStatusMessage(result);
  onProgress({
    phase: status.error ? 'error' : 'done',
    message: status.message,
    error: status.error,
  });
  return result;
}
