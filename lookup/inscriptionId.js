// Inscription ids follow kit/inscriptionId.js. This parser stays quiet and also
// accepts an ordinals.com URL, because that is what people paste from the address bar.
// Hex and the "i" separator are case-insensitive. A URL id has to be one whole
// path segment: the shared rules reject a leading zero and an index past u32.
//
// /r/metadata/<id>/extra still resolves. ord 0.29.1 matches that metadata route
// as a single path segment (server.rs:339) and would 404 when another segment
// follows the id. Walking every segment is intentional: children, inscription,
// and gallery routes carry a page or other segment after the id.
//
// A percent-encoded id is decoded before those rules run. A bad escape is left
// as written so decodeURIComponent cannot throw.

import { isValidInscriptionId, parseCanonicalInscriptionId } from '../kit/inscriptionId.js';

export { isValidInscriptionId };

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function fromUrl(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host !== 'ordinals.com' && host !== 'www.ordinals.com') return null;
  const segments = url.pathname.split('/').filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i--) {
    const parsed = parseCanonicalInscriptionId(safeDecode(segments[i]));
    if (parsed) return parsed;
  }
  return null;
}

export function parseInscriptionId(input) {
  let text = String(input ?? '').trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    text = text.slice(1, -1).trim();
  }
  if (!text) return null;
  text = safeDecode(text);
  const direct = parseCanonicalInscriptionId(text);
  if (direct) return direct;
  if (/^ordinals\.com\//i.test(text)) return fromUrl(`https://${text}`);
  return fromUrl(text);
}
