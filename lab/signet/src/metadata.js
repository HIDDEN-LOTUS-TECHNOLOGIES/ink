// Tag 5 metadata for the signet inscribe page.
// JSON is encoded with the kit encoder. Validation reuses kit/tag5Validator.js
// from PR #29, which is on main.

import { encodeCbor, tag5Chunks, tag5Plan, toHex } from '../../../kit/cbor.js';
import { renderTag5Value, validateTag5 } from '../../../kit/tag5Validator.js';

function looksLikeJson(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  const c = s[0];
  return c === '{' || c === '[' || c === '"' || c === '-' || (c >= '0' && c <= '9')
    || s === 'true' || s === 'false' || s === 'null';
}

function hexToBytes(hex) {
  const clean = String(hex ?? '').trim().replace(/^0x/i, '').replace(/\s+/g, '');
  if (!clean) throw new Error('Paste JSON or CBOR hex, or leave metadata empty.');
  if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2) {
    throw new Error('Metadata is not JSON and not even-length CBOR hex.');
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function previewFromValidation(result) {
  return {
    ok: result.ok,
    errors: result.errors,
    warnings: result.warnings,
    value: result.value,
    text: result.text || (result.value != null ? renderTag5Value(result.value) : ''),
  };
}

export function describeMetadataBytes(bytes) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (!src.length) {
    return {
      ok: true,
      empty: true,
      bytes: src,
      hex: '',
      byteLength: 0,
      chunkCount: 0,
      chunks: [],
      warnings: [],
      errors: [],
      text: '',
      value: null,
    };
  }
  const hex = toHex(src);
  const checked = validateTag5(hex);
  const plan = tag5Plan(src);
  const preview = previewFromValidation(checked);
  return {
    ok: checked.ok,
    empty: false,
    bytes: src,
    hex,
    byteLength: src.length,
    chunkCount: plan.chunks.length,
    chunks: plan.chunks,
    warnings: preview.warnings,
    errors: preview.errors,
    text: preview.text,
    value: preview.value,
  };
}

export function encodeMetadataJson(value) {
  return encodeCbor(value);
}

export function parseMetadataJson(text) {
  let value;
  try {
    value = JSON.parse(String(text));
  } catch (err) {
    throw new Error(`Metadata JSON is invalid: ${err.message}`);
  }
  const bytes = encodeMetadataJson(value);
  const described = describeMetadataBytes(bytes);
  if (!described.ok) {
    throw new Error(described.errors[0] || 'Encoded metadata is not valid Tag 5 CBOR.');
  }
  return described;
}

export function parseMetadataHex(text) {
  const bytes = hexToBytes(text);
  const described = describeMetadataBytes(bytes);
  if (!described.ok) {
    throw new Error(described.errors[0] || 'Metadata CBOR is invalid.');
  }
  return described;
}

/** Accept pasted JSON or CBOR hex. Empty input means no Tag 5 metadata. */
export function parseMetadataInput(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return describeMetadataBytes(new Uint8Array());
  if (looksLikeJson(raw)) return parseMetadataJson(raw);
  return parseMetadataHex(raw);
}

export function parseMetadataJsonFile(text) {
  return parseMetadataJson(text);
}

export function metadataChunkCount(byteLength) {
  if (!byteLength) return 0;
  return tag5Chunks(new Uint8Array(byteLength)).length;
}
