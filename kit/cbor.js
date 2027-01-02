// Browser CBOR encoder for ordinals Tag 5 metadata.
// Replaces the Node `cbor` package used by packz-framework src/utils/ordinals/cborGenerator.ts.
// HTML script-tag embedding is intentionally not ported.

const textEncoder = new TextEncoder();

function concat(parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function head(major, n) {
  if (n < 24) return Uint8Array.of((major << 5) | n);
  if (n < 0x100) return Uint8Array.of((major << 5) | 24, n);
  if (n < 0x10000) return Uint8Array.of((major << 5) | 25, n >> 8, n & 0xff);
  if (n < 0x100000000) {
    const b = new Uint8Array(5);
    b[0] = (major << 5) | 26;
    new DataView(b.buffer).setUint32(1, n);
    return b;
  }
  const b = new Uint8Array(9);
  b[0] = (major << 5) | 27;
  const hi = Math.floor(n / 0x100000000);
  const lo = n >>> 0;
  const view = new DataView(b.buffer);
  view.setUint32(1, hi);
  view.setUint32(5, lo);
  return b;
}

export function encodeCbor(value) {
  if (value === null || value === undefined) return Uint8Array.of(0xf6);
  if (value === false) return Uint8Array.of(0xf4);
  if (value === true) return Uint8Array.of(0xf5);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('CBOR encoding failed: non-finite number');
    if (Number.isInteger(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER) {
      if (value >= 0) return head(0, value);
      return head(1, -1 - value);
    }
    const b = new Uint8Array(9);
    b[0] = 0xfb;
    new DataView(b.buffer).setFloat64(1, value);
    return b;
  }
  if (typeof value === 'string') return concat([head(3, textEncoder.encode(value).length), textEncoder.encode(value)]);
  if (value instanceof Uint8Array) return concat([head(2, value.length), value]);
  if (Array.isArray(value)) return concat([head(4, value.length), ...value.map(encodeCbor)]);
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined);
    return concat([head(5, keys.length), ...keys.flatMap((k) => [encodeCbor(k), encodeCbor(value[k])])]);
  }
  throw new Error(`CBOR encoding failed: unsupported value ${typeof value}`);
}

export function decodeCbor(bytes) {
  const view = bytes instanceof DataView ? bytes : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  function read(n) {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = view.getUint8(o++);
    return out;
  }
  function readLen(ai) {
    if (ai < 24) return ai;
    if (ai === 24) return view.getUint8(o++);
    if (ai === 25) { const n = view.getUint16(o); o += 2; return n; }
    if (ai === 26) { const n = view.getUint32(o); o += 4; return n; }
    throw new Error('CBOR length too large');
  }
  function val() {
    const b = view.getUint8(o++);
    const major = b >> 5;
    const ai = b & 31;
    if (major === 0) return readLen(ai);
    if (major === 1) return -1 - readLen(ai);
    if (major === 2) return read(readLen(ai));
    if (major === 3) return new TextDecoder().decode(read(readLen(ai)));
    if (major === 4) {
      const n = readLen(ai);
      const arr = [];
      for (let i = 0; i < n; i++) arr.push(val());
      return arr;
    }
    if (major === 5) {
      const n = readLen(ai);
      const obj = {};
      for (let i = 0; i < n; i++) {
        const k = val();
        obj[k] = val();
      }
      return obj;
    }
    if (major === 7 && ai === 20) return false;
    if (major === 7 && ai === 21) return true;
    if (major === 7 && ai === 22) return null;
    if (major === 7 && ai === 27) { const n = view.getFloat64(o); o += 8; return n; }
    throw new Error(`CBOR decode failed at major ${major}`);
  }
  const value = val();
  if (o !== bytes.length) throw new Error('CBOR decode did not consume the buffer');
  return value;
}

export function toHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Tag 5 metadata is chunked the same way as Tag 17 properties.
// ord 0.29.1 src/inscriptions/tag.rs Tag::append pushes the 1-byte tag
// before every 520-byte chunk (MAX_SCRIPT_ELEMENT_SIZE). That tag push is
// 2 script bytes. propertiesFieldBytes in estimate/size.js uses the same
// count. Witness bytes are 1 weight unit, so added vbytes are ceil(script / 4).
const CHUNK = 520;

function dataPushHeader(length) {
  if (length < 76) return 1;
  if (length <= 255) return 2;
  return 3;
}

export function chunkedTagScriptBytes(byteLength) {
  if (!Number.isFinite(byteLength) || byteLength <= 0) return 0;
  const length = Math.floor(byteLength);
  let script = 0;
  let left = length;
  while (left > 0) {
    const n = Math.min(CHUNK, left);
    script += 2 + dataPushHeader(n) + n;
    left -= n;
  }
  return script;
}

/** Witness-discount estimate for carrying these metadata bytes as Tag 5. */
export function estimateAddedVbytes(byteLength) {
  return Math.ceil(chunkedTagScriptBytes(byteLength) / 4);
}

function metadataCbor(metadata) {
  return encodeCbor(JSON.parse(JSON.stringify(metadata)));
}

export class CBORGenerator {
  constructor(config) {
    this.config = config;
  }

  generateMetadata(tokenId, traits, options = {}) {
    const metadata = { name: `${this.config.collectionName} #${tokenId}`, attributes: traits };
    if (options.description || this.config.collectionDescription) metadata.description = options.description || this.config.collectionDescription;
    if (options.image) metadata.image = options.image;
    if (options.animationUrl) metadata.animation_url = options.animationUrl;
    if (this.config.websiteUrl) metadata.external_url = this.config.websiteUrl;
    if (options.backgroundColor) metadata.background_color = options.backgroundColor;
    return metadata;
  }

  encodeCBOR(metadata) {
    try {
      const bytes = metadataCbor(metadata);
      console.info('Generated CBOR metadata', { name: metadata.name, attributes: metadata.attributes.length, size: bytes.length });
      return bytes;
    } catch (error) {
      console.error('Failed to encode CBOR metadata', error);
      throw new Error(`CBOR encoding failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  validateMetadata(metadata) {
    const errors = [];
    if (!metadata.name) errors.push('Missing name field');
    if (!metadata.attributes || !Array.isArray(metadata.attributes)) errors.push('Missing or invalid attributes array');
    else metadata.attributes.forEach((attr, index) => {
      if (!attr.trait_type) errors.push(`Attribute ${index}: missing trait_type`);
      if (attr.value === undefined || attr.value === null) errors.push(`Attribute ${index}: missing value`);
    });
    return { valid: errors.length === 0, errors };
  }
}

// True when `name` already carries this item's ` #n` as its own token, including
// a suffix such as " (Parent)". ` #1` does not match inside ` #10`.
export function nameHasItemNumber(name, n) {
  if (n == null || n === '') return false;
  const token = ` #${n}`;
  const text = String(name ?? '');
  let from = 0;
  while (from <= text.length) {
    const at = text.indexOf(token, from);
    if (at < 0) return false;
    const next = text[at + token.length];
    if (next === undefined || next < '0' || next > '9') return true;
    from = at + 1;
  }
  return false;
}

// Inscribed OpenSea name. Keep the item name when it already includes this
// item's number; otherwise strip a trailing " #digits" and append ` #n`.
export function kitTag5Name(item) {
  const raw = String(item?.name ?? '');
  if (nameHasItemNumber(raw, item?.n)) return raw;
  const collectionName = raw.replace(/ #\d+$/, '') || 'Collection';
  return `${collectionName} #${item?.n}`;
}

// Show metadata hex in kit/kit.js. The inscribed object is
// { name: "<collection> #<n>", attributes: [{ trait_type, value }] }.
function traitAttributeValue(value) {
  if (value == null) return '';
  if (typeof value !== 'object') return String(value);
  if (Array.isArray(value)) return value.map(traitAttributeValue).filter(Boolean).join(', ');
  return Object.entries(value).map(([key, nested]) => `${key}: ${traitAttributeValue(nested)}`).join(' · ');
}

export function kitTag5Metadata(item) {
  const traits = Object.entries(item?.t || {}).map(([trait_type, value]) => ({
    trait_type,
    value: traitAttributeValue(value),
  }));
  return { name: kitTag5Name(item), attributes: traits };
}

function onChainTraitValue(value) {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Number.isInteger(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER) return value;
    return value;
  }
  if (typeof value === 'string' && /^-?(?:0|[1-9]\d*)$/.test(value)) {
    const n = Number(value);
    if (Number.isSafeInteger(n) && String(n) === value) return n;
  }
  if (Array.isArray(value)) return value.map(onChainTraitValue);
  if (value && typeof value === 'object' && !(value instanceof Uint8Array)) {
    const out = {};
    for (const [key, nested] of Object.entries(value)) out[key] = onChainTraitValue(nested);
    return out;
  }
  return value;
}

// On-chain Tag 5 map: trait name to value, in the item's trait order.
// Numbers stay integers when the source is a number or an integer string
// that round-trips exactly. Booleans and null are kept. `name` is omitted
// unless includeName is set.
export function kitTag5OnChainMap(item, { includeName = false } = {}) {
  const out = {};
  if (includeName) out.name = kitTag5Name(item);
  for (const [key, value] of Object.entries(item?.t || {})) {
    out[key] = onChainTraitValue(value);
  }
  return out;
}

export function kitTag5Value(item, options = {}) {
  if (options.shape === 'attributes') return kitTag5Metadata(item);
  return kitTag5OnChainMap(item, options);
}

export function kitTag5ScriptBytes(item) {
  return chunkedTagScriptBytes(metadataCbor(kitTag5Metadata(item)).length);
}

export function encodeKitTag5(item) {
  // encodeCBOR only encodes the object it is given. Config is not read.
  return new CBORGenerator({}).encodeCBOR(kitTag5Metadata(item));
}

export function encodeKitTag5Choice(item, options = {}) {
  if (options.shape === 'attributes') return encodeKitTag5(item);
  return encodeCbor(kitTag5OnChainMap(item, options));
}

export function tag5Chunks(bytes) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const chunks = [];
  for (let i = 0; i < src.length; i += CHUNK) chunks.push(src.subarray(i, i + CHUNK));
  return chunks;
}

export function tag5Plan(bytes) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return {
    bytes: src,
    chunks: tag5Chunks(src),
    byteLength: src.length,
    scriptBytes: chunkedTagScriptBytes(src.length),
    addedVbytes: estimateAddedVbytes(src.length),
  };
}

/** CBOR bytes for `value`, plus the 520-byte Tag 5 chunk plan. */
export function buildTag5(value) {
  return tag5Plan(encodeCbor(value));
}

export const cborUtils = {
  calculateSize(metadata) {
    return new TextEncoder().encode(JSON.stringify(metadata)).length;
  },
  metadataBytes(metadata) {
    return encodeCbor(JSON.parse(JSON.stringify(metadata)));
  },
};
