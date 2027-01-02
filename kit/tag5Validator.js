// Tag 5 CBOR validator. Pure, no DOM. Untrusted hex is decoded with
// lookup/cbor.js, which keeps map keys off Object.prototype.

import { decodeCbor } from '../lookup/cbor.js';

const CHUNK = 520;
const ORD = [0x6f, 0x72, 0x64];

function hexToBytes(hex) {
  const clean = String(hex ?? '').trim().replace(/^0x/i, '').replace(/\s+/g, '');
  if (!clean) throw new Error('Paste Tag 5 hex or a reveal script hex.');
  if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2) {
    throw new Error('Input is not even-length hexadecimal.');
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function toUpperHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function concatBytes(parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function assignKey(obj, key, value) {
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
    Object.defineProperty(obj, key, { value, enumerable: true, configurable: true, writable: true });
    return;
  }
  obj[key] = value;
}

function keyId(key) {
  if (typeof key === 'string') return `s:${key}`;
  if (typeof key === 'number' || typeof key === 'bigint' || typeof key === 'boolean' || key == null) {
    return `p:${String(key)}`;
  }
  if (key instanceof Uint8Array) return `b:${toUpperHex(key)}`;
  try {
    return `j:${JSON.stringify(key)}`;
  } catch {
    return 'j:key';
  }
}

function keyToString(key) {
  if (typeof key === 'string') return key;
  if (typeof key === 'number' || typeof key === 'bigint' || typeof key === 'boolean' || key == null) return String(key);
  if (key instanceof Uint8Array) return toUpperHex(key);
  try {
    return JSON.stringify(key);
  } catch {
    return 'key';
  }
}

function readPush(script, offset) {
  if (offset >= script.length) return { error: 'Script ended while reading a push.', offset };
  const op = script[offset];
  if (op === 0x00) return { kind: 'push', bytes: new Uint8Array(), next: offset + 1, empty: true };
  if (op >= 0x01 && op <= 0x4b) {
    const start = offset + 1;
    const end = start + op;
    if (end > script.length) return { error: 'Script push ran past the end.', offset };
    return { kind: 'push', bytes: script.subarray(start, end), next: end, empty: false };
  }
  if (op === 0x4c) {
    if (offset + 2 > script.length) return { error: 'OP_PUSHDATA1 ran past the end.', offset };
    const n = script[offset + 1];
    const start = offset + 2;
    const end = start + n;
    if (end > script.length) return { error: 'OP_PUSHDATA1 payload ran past the end.', offset };
    return { kind: 'push', bytes: script.subarray(start, end), next: end, empty: n === 0 };
  }
  if (op === 0x4d) {
    if (offset + 3 > script.length) return { error: 'OP_PUSHDATA2 ran past the end.', offset };
    const n = script[offset + 1] | (script[offset + 2] << 8);
    const start = offset + 3;
    const end = start + n;
    if (end > script.length) return { error: 'OP_PUSHDATA2 payload ran past the end.', offset };
    return { kind: 'push', bytes: script.subarray(start, end), next: end, empty: n === 0 };
  }
  if (op === 0x4e) {
    if (offset + 5 > script.length) return { error: 'OP_PUSHDATA4 ran past the end.', offset };
    const n = script[offset + 1] | (script[offset + 2] << 8) | (script[offset + 3] << 16) | (script[offset + 4] << 24);
    const start = offset + 5;
    const end = start + (n >>> 0);
    if (end > script.length) return { error: 'OP_PUSHDATA4 payload ran past the end.', offset };
    return { kind: 'push', bytes: script.subarray(start, end), next: end, empty: n === 0 };
  }
  if (op >= 0x51 && op <= 0x60) {
    return { kind: 'small', value: op - 0x50, next: offset + 1 };
  }
  return { kind: 'op', opcode: op, next: offset + 1 };
}

function isOrdPush(push) {
  return push?.kind === 'push' && push.bytes.length === 3 && push.bytes[0] === ORD[0] && push.bytes[1] === ORD[1] && push.bytes[2] === ORD[2];
}

function tagNumber(item) {
  if (item?.kind === 'small') return item.value;
  if (item?.kind === 'push' && item.bytes.length === 1) return item.bytes[0];
  if (item?.kind === 'push' && item.bytes.length === 0) return 0;
  return null;
}

export function findOrdEnvelope(script) {
  for (let i = 0; i + 2 < script.length; i++) {
    if (script[i] !== 0x00 || script[i + 1] !== 0x63) continue;
    const ord = readPush(script, i + 2);
    if (ord.error || !isOrdPush(ord)) continue;
    return { start: i, payloadAt: ord.next };
  }
  return null;
}

export function extractTag5Chunks(script) {
  const envelope = findOrdEnvelope(script);
  if (!envelope) {
    return { found: false, chunks: [], errors: ['No OP_FALSE OP_IF "ord" envelope found.'] };
  }
  const chunks = [];
  const errors = [];
  let o = envelope.payloadAt;
  while (o < script.length) {
    if (script[o] === 0x68) break;
    const tagItem = readPush(script, o);
    if (tagItem.error) {
      errors.push(tagItem.error);
      break;
    }
    if (tagItem.kind === 'op' && tagItem.opcode === 0x68) break;
    if (tagItem.kind === 'push' && tagItem.empty) {
      o = tagItem.next;
      while (o < script.length && script[o] !== 0x68) {
        const body = readPush(script, o);
        if (body.error) {
          errors.push(body.error);
          break;
        }
        o = body.next;
      }
      break;
    }
    const tag = tagNumber(tagItem);
    o = tagItem.next;
    const value = readPush(script, o);
    if (value.error) {
      errors.push(value.error);
      break;
    }
    if (value.kind !== 'push') {
      errors.push('Tag value is not a data push.');
      break;
    }
    o = value.next;
    if (tag === 5) {
      if (value.bytes.length > CHUNK) {
        errors.push(`Tag 5 chunk is ${value.bytes.length} bytes; each chunk must be at most 520 bytes.`);
      }
      chunks.push(value.bytes);
    }
  }
  return { found: true, chunks, errors, metadata: concatBytes(chunks) };
}

function scanCbor(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let o = 0;
  const warnings = [];
  const seenWarn = new Set();

  function warn(kind, message) {
    const key = `${kind}:${message}`;
    if (seenWarn.has(key)) return;
    seenWarn.add(key);
    warnings.push({ kind, message });
  }

  function fail(message, offset = o) {
    const err = new Error(message);
    err.offset = offset;
    throw err;
  }

  function need(n) {
    if (o + n > view.length) fail('CBOR decode ran past the end', o);
  }

  function u8() {
    need(1);
    return view[o++];
  }

  function readLen(ai, start) {
    if (ai < 24) return ai;
    if (ai === 24) return u8();
    if (ai === 25) {
      need(2);
      const n = (view[o] << 8) | view[o + 1];
      o += 2;
      return n;
    }
    if (ai === 26) {
      need(4);
      const n = ((view[o] * 0x1000000) + (view[o + 1] << 16) + (view[o + 2] << 8) + view[o + 3]) >>> 0;
      o += 4;
      return n;
    }
    if (ai === 27) {
      need(8);
      let n = 0n;
      for (let i = 0; i < 8; i++) n = (n << 8n) + BigInt(view[o++]);
      return n;
    }
    fail('CBOR additional info is reserved', start);
  }

  function asLength(n, start) {
    if (typeof n === 'bigint') {
      if (n > BigInt(Number.MAX_SAFE_INTEGER)) fail('CBOR length is too large', start);
      return Number(n);
    }
    return n;
  }

  function readBytes(n) {
    need(n);
    const out = view.slice(o, o + n);
    o += n;
    return out;
  }

  function atBreak() {
    if (o >= view.length) fail('CBOR decode ran past the end', o);
    if (view[o] !== 0xff) return false;
    o += 1;
    return true;
  }

  function integerValue(major, raw) {
    const n = typeof raw === 'bigint' ? raw : BigInt(raw);
    if (n > 0xffffffffffffffffn) {
      warn('bigint', 'Integer beyond 64 bits; may fail to display in ord.');
    }
    if (major === 0) {
      if (n <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(n);
      return n;
    }
    const signed = -1n - n;
    if (signed >= BigInt(Number.MIN_SAFE_INTEGER)) return Number(signed);
    return signed;
  }

  function readIndefinite(major) {
    warn('indefinite', 'Indefinite-length item; may fail to display in ord.');
    if (major === 2 || major === 3) {
      const parts = [];
      while (!atBreak()) {
        const chunk = readValue();
        if (major === 2 && !(chunk instanceof Uint8Array)) fail('CBOR byte string chunk is not bytes');
        if (major === 3 && typeof chunk !== 'string') fail('CBOR text chunk is not text');
        parts.push(chunk);
      }
      return major === 2 ? concatBytes(parts) : parts.join('');
    }
    if (major === 4) {
      const arr = [];
      while (!atBreak()) arr.push(readValue());
      return arr;
    }
    if (major === 5) {
      const obj = {};
      const seen = new Set();
      while (!atBreak()) {
        const key = readValue();
        const id = keyId(key);
        if (seen.has(id)) warn('duplicate', `Duplicate map key ${keyToString(key)}.`);
        seen.add(id);
        assignKey(obj, keyToString(key), readValue());
      }
      return obj;
    }
    fail('CBOR indefinite length is not allowed here');
  }

  function readValue() {
    const start = o;
    const b = u8();
    if (b === 0xff) fail('CBOR unexpected break', start);
    const major = b >> 5;
    const ai = b & 31;
    if (ai === 31) return readIndefinite(major);
    if (ai >= 28 && ai <= 30) fail('CBOR additional info is reserved', start);
    if (major === 0) return integerValue(0, readLen(ai, start));
    if (major === 1) return integerValue(1, readLen(ai, start));
    if (major === 2) return readBytes(asLength(readLen(ai, start), start));
    if (major === 3) return new TextDecoder().decode(readBytes(asLength(readLen(ai, start), start)));
    if (major === 4) {
      const n = asLength(readLen(ai, start), start);
      const arr = [];
      for (let i = 0; i < n; i++) arr.push(readValue());
      return arr;
    }
    if (major === 5) {
      const n = asLength(readLen(ai, start), start);
      const obj = {};
      const seen = new Set();
      for (let i = 0; i < n; i++) {
        const key = readValue();
        const id = keyId(key);
        if (seen.has(id)) warn('duplicate', `Duplicate map key ${keyToString(key)}.`);
        seen.add(id);
        assignKey(obj, keyToString(key), readValue());
      }
      return obj;
    }
    if (major === 6) {
      const tag = readLen(ai, start);
      warn('tag', 'CBOR tag; may fail to display in ord.');
      const tagNum = typeof tag === 'bigint' ? tag : BigInt(tag);
      if (tagNum === 2n || tagNum === 3n) {
        warn('bigint', 'Integer beyond 64 bits; may fail to display in ord.');
      }
      return readValue();
    }
    if (major === 7) {
      if (ai === 20) return false;
      if (ai === 21) return true;
      if (ai === 22 || ai === 23) return null;
      if (ai === 25) {
        warn('float', 'Float; may fail to display in ord.');
        need(2);
        const half = (view[o] << 8) | view[o + 1];
        o += 2;
        const sign = half & 0x8000 ? -1 : 1;
        const exp = (half >> 10) & 0x1f;
        const frac = half & 0x3ff;
        if (exp === 0) return sign * (frac / 1024) * 2 ** -14;
        if (exp === 31) return frac ? Number.NaN : sign * Number.POSITIVE_INFINITY;
        return sign * (1 + frac / 1024) * 2 ** (exp - 15);
      }
      if (ai === 26) {
        warn('float', 'Float; may fail to display in ord.');
        const raw = readBytes(4);
        return new DataView(raw.buffer, raw.byteOffset, 4).getFloat32(0);
      }
      if (ai === 27) {
        warn('float', 'Float; may fail to display in ord.');
        const raw = readBytes(8);
        return new DataView(raw.buffer, raw.byteOffset, 8).getFloat64(0);
      }
      fail(`CBOR decode failed at major ${major}`, start);
    }
    fail(`CBOR decode failed at major ${major}`, start);
  }

  try {
    if (!view.length) fail('CBOR decode ran past the end', 0);
    const value = readValue();
    return { ok: true, value, end: o, warnings, trailing: o !== view.length, trailingOffset: o };
  } catch (err) {
    return {
      ok: false,
      error: err.message,
      offset: err.offset ?? o,
      warnings,
      end: o,
    };
  }
}

export function renderTag5Value(value, indent = 0) {
  const pad = '  '.repeat(indent);
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return toUpperHex(value);
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return value.map((item) => `${pad}- ${renderTag5Value(item, indent + 1)}`).join('\n');
  }
  if (typeof value === 'object') {
    const keys = Reflect.ownKeys(value).filter((k) => Object.prototype.propertyIsEnumerable.call(value, k));
    if (!keys.length) return '{}';
    return keys.map((key) => {
      const rendered = renderTag5Value(value[key], indent + 1);
      const nested = rendered.includes('\n');
      return nested ? `${pad}${String(key)}:\n${rendered}` : `${pad}${String(key)}: ${rendered}`;
    }).join('\n');
  }
  return String(value);
}

function decodeFirstItem(bytes, end) {
  const slice = bytes.subarray(0, end);
  try {
    return { value: decodeCbor(slice), decodedWithLookup: true };
  } catch (err) {
    return { value: null, decodedWithLookup: false, decodeError: err.message };
  }
}

export function validateTag5(input) {
  const errors = [];
  const warnings = [];
  let bytes;
  try {
    bytes = hexToBytes(input);
  } catch (err) {
    return {
      ok: false,
      source: 'hex',
      errors: [err.message],
      warnings,
      chunks: [],
      metadata: new Uint8Array(),
      value: null,
      text: '',
    };
  }

  let source = 'cbor';
  let chunks = [];
  let metadata = bytes;
  const envelope = findOrdEnvelope(bytes);
  if (envelope) {
    source = 'script';
    const extracted = extractTag5Chunks(bytes);
    errors.push(...extracted.errors);
    chunks = extracted.chunks;
    metadata = extracted.metadata || concatBytes(chunks);
    if (!chunks.length && !extracted.errors.length) errors.push('Envelope has no Tag 5 metadata pushes.');
  }

  const scan = scanCbor(metadata);
  warnings.push(...scan.warnings.map((w) => w.message));

  let value = null;
  let text = '';
  if (!scan.ok) {
    errors.push(`Invalid CBOR at byte offset ${scan.offset}: ${scan.error}`);
  } else {
    if (scan.trailing) {
      errors.push(`Trailing bytes after the first CBOR item at byte offset ${scan.trailingOffset}.`);
    }
    const decoded = decodeFirstItem(metadata, scan.end);
    if (decoded.decodedWithLookup) value = decoded.value;
    else {
      value = scan.value;
      if (decoded.decodeError) warnings.push(`Lookup decoder: ${decoded.decodeError}`);
    }
    text = renderTag5Value(value);
  }

  const uniqueWarnings = [...new Set(warnings)];
  return {
    ok: errors.length === 0 && scan.ok && !scan.trailing,
    source,
    errors,
    warnings: uniqueWarnings,
    chunks,
    metadata,
    value,
    text,
    offset: scan.ok ? (scan.trailing ? scan.trailingOffset : null) : scan.offset,
  };
}

export function formatTag5Validation(result) {
  const lines = [];
  lines.push(result.ok ? 'Valid Tag 5 CBOR.' : 'Invalid Tag 5 CBOR.');
  lines.push(result.source === 'script' ? 'Read Tag 5 pushes from the reveal script envelope.' : 'Read pasted CBOR hex.');
  if (result.chunks.length) {
    lines.push(`${result.chunks.length} Tag 5 chunk${result.chunks.length === 1 ? '' : 's'}, ${result.metadata.length} metadata bytes.`);
  } else if (result.metadata.length) {
    lines.push(`${result.metadata.length} metadata bytes.`);
  }
  for (const error of result.errors) lines.push(`Error: ${error}`);
  for (const warning of result.warnings) lines.push(`Warning: ${warning}`);
  if (result.text) {
    lines.push('Decoded value:');
    lines.push(result.text);
  }
  return lines.join('\n');
}
