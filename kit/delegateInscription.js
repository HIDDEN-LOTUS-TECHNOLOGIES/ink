// Tag 11 delegate encode/decode and an optional ordinals.com existence check.
// docs.ordinals.com/inscriptions/delegate.html — Specification:
// Include tag 11, i.e. OP_PUSH 11, with the serialized binary inscription ID of D,
// serialized as the 32-byte TXID, followed by the four-byte little-endian INDEX,
// with trailing zeroes omitted.
// NB The bytes of a bitcoin transaction ID are reversed in their text representation,
// so the serialized transaction ID will be in the opposite order.
// The delegate field value uses the same encoding as the parent field.
// See docs.ordinals.com/inscriptions/provenance.html for inscription ID encodings.

import { isValidInscriptionId, parseCanonicalInscriptionId } from './inscriptionId.js';

export { isValidInscriptionId };

export const ORDINALS_ORIGIN = 'https://ordinals.com';

export function parseInscriptionId(inscriptionId) {
  return parseCanonicalInscriptionId(inscriptionId);
}

function encodeIndexLittleEndian(index) {
  if (!Number.isSafeInteger(index) || index < 0 || index > 0xffffffff) {
    throw new Error(`Inscription index does not fit in u32: ${index}`);
  }
  // docs.ordinals.com/inscriptions/delegate.html: four-byte little-endian INDEX,
  // with trailing zeroes omitted. Index 0 therefore contributes no extra bytes.
  if (index === 0) return new Uint8Array(0);
  const buffer = new Uint8Array(4);
  new DataView(buffer.buffer).setUint32(0, index, true);
  let last = 3;
  while (last > 0 && buffer[last] === 0) last -= 1;
  return buffer.slice(0, last + 1);
}

export function encodeDelegateTag11(inscriptionId) {
  const parsed = parseInscriptionId(inscriptionId);
  if (!parsed) throw new Error(`Invalid delegate inscription ID: ${inscriptionId}`);
  const txid = new Uint8Array(32);
  for (let i = 0; i < 32; i++) txid[i] = Number.parseInt(parsed.txid.slice(i * 2, i * 2 + 2), 16);
  // Display txid bytes are reversed relative to the serialized TXID.
  txid.reverse();
  const index = encodeIndexLittleEndian(parsed.index);
  const out = new Uint8Array(txid.length + index.length);
  out.set(txid, 0);
  out.set(index, txid.length);
  return out;
}

export function decodeDelegateTag11(tag11) {
  const bytes = tag11 instanceof Uint8Array ? tag11 : Uint8Array.from(tag11);
  if (bytes.length < 32) throw new Error('Invalid Tag 11 buffer: too short');
  if (bytes.length > 36) throw new Error('Invalid Tag 11 buffer: index too large');
  const txidBytes = bytes.slice(0, 32);
  txidBytes.reverse();
  const txid = [...txidBytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const indexBytes = bytes.slice(32);
  const padded = new Uint8Array(4);
  padded.set(indexBytes);
  const index = new DataView(padded.buffer).getUint32(0, true);
  return `${txid}i${index}`;
}

export function delegateTag11Hex(inscriptionId) {
  return [...encodeDelegateTag11(inscriptionId)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function decodeDelegateTag11Hex(hex) {
  const clean = String(hex || '').trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]*$/.test(clean) || clean.length % 2) {
    throw new Error('Tag 11 hex is not even-length hexadecimal.');
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return decodeDelegateTag11(bytes);
}

function canonicalId(id) {
  const parsed = parseInscriptionId(id);
  if (!parsed) throw new Error('That is not an inscription id.');
  return parsed.id;
}

export function delegateInscriptionUrl(id) {
  const url = new URL(`/r/inscription/${canonicalId(id)}`, ORDINALS_ORIGIN);
  if (url.origin !== ORDINALS_ORIGIN) throw new Error('Refused non-ordinals.com URL.');
  if (url.protocol !== 'https:') throw new Error('Refused non-HTTPS endpoint.');
  return url.toString();
}

function onlineMessage(kind, detail) {
  if (kind === 'rate') {
    return 'ordinals.com returned 429 (rate limited). This page does not retry. Try the optional check again later.';
  }
  if (kind === 'missing') {
    return 'Delegate inscription was not found on ordinals.com.';
  }
  if (kind === 'http') {
    return `ordinals.com returned ${detail}. This page does not retry.`;
  }
  if (kind === 'json') {
    return 'ordinals.com did not return inscription JSON.';
  }
  if (kind === 'network') {
    return `Could not reach ordinals.com (${detail}). This page does not retry.`;
  }
  return String(detail || 'Online check failed.');
}

/**
 * Optional online check. One GET, no retry loop.
 * Confirms the delegate exists and returns its content type.
 */
export async function checkDelegateOnline(id, fetchImpl = fetch) {
  const canonical = canonicalId(id);
  const url = delegateInscriptionUrl(canonical);
  let res;
  try {
    res = await fetchImpl(url);
  } catch (err) {
    const message = onlineMessage('network', err && err.message ? err.message : 'network error');
    const error = new Error(message);
    error.code = 'network';
    throw error;
  }
  if (res.status === 429) {
    const error = new Error(onlineMessage('rate'));
    error.code = 'rate';
    throw error;
  }
  if (res.status === 404) {
    const error = new Error(onlineMessage('missing'));
    error.code = 'missing';
    throw error;
  }
  if (!res.ok) {
    const error = new Error(onlineMessage('http', res.status));
    error.code = 'http';
    throw error;
  }
  let body;
  try {
    body = JSON.parse(await res.text());
  } catch {
    const error = new Error(onlineMessage('json'));
    error.code = 'json';
    throw error;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    const error = new Error(onlineMessage('json'));
    error.code = 'json';
    throw error;
  }
  const got = parseInscriptionId(body.id);
  if (!got || got.id !== canonical) {
    const error = new Error('ordinals.com returned a different inscription id.');
    error.code = 'mismatch';
    throw error;
  }
  const contentType = body.content_type == null ? '' : body.content_type;
  if (typeof contentType !== 'string') {
    const error = new Error('ordinals.com returned an unexpected content type.');
    error.code = 'json';
    throw error;
  }
  return {
    id: canonical,
    exists: true,
    contentType,
    message: contentType
      ? `Delegate exists on ordinals.com. Content type: ${contentType}`
      : 'Delegate exists on ordinals.com. Content type: (none)',
  };
}
