// Bitcoin address format checks with no network lookup.
// Prefixes follow Bitcoin Core / BIP 173 / BIP 350:
// mainnet bc1 / 1 / 3, testnet and signet tb1 / m / n / 2, regtest bcrt1.

const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function polymod(values) {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= gen[i];
  }
  return chk >>> 0;
}

function hrpExpand(hrp) {
  const out = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function convertBits(data, from, to, pad) {
  let acc = 0;
  let bits = 0;
  const out = [];
  const maxv = (1 << to) - 1;
  for (const value of data) {
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits) out.push((acc << (to - bits)) & maxv);
  } else if (bits >= from || ((acc << (to - bits)) & maxv)) {
    return null;
  }
  return out;
}

function decodeBech32(addr) {
  if (addr.length < 8 || addr.length > 90) return null;
  const lower = addr.toLowerCase();
  const upper = addr.toUpperCase();
  if (addr !== lower && addr !== upper) return null;
  const text = lower;
  const pos = text.lastIndexOf('1');
  if (pos < 1 || pos + 7 > text.length) return null;
  const hrp = text.slice(0, pos);
  const data = [];
  for (const ch of text.slice(pos + 1)) {
    const idx = BECH32.indexOf(ch);
    if (idx === -1) return null;
    data.push(idx);
  }
  const spec = polymod([...hrpExpand(hrp), ...data]);
  let encoding = null;
  if (spec === 1) encoding = 'bech32';
  else if (spec === 0x2bc830a3) encoding = 'bech32m';
  else return null;
  const values = data.slice(0, -6);
  if (!values.length) return null;
  const version = values[0];
  const program = convertBits(values.slice(1), 5, 8, false);
  if (!program || version > 16) return null;
  if (version === 0 && encoding !== 'bech32') return null;
  if (version !== 0 && encoding !== 'bech32m') return null;
  if (version === 0 && program.length !== 20 && program.length !== 32) return null;
  if (program.length < 2 || program.length > 40) return null;
  return { hrp, version, program };
}

function base58Decode(text) {
  if (![...text].every((ch) => BASE58.includes(ch))) return null;
  let zeros = 0;
  while (zeros < text.length && text[zeros] === '1') zeros += 1;
  const bytes = [];
  for (const ch of text) {
    let carry = BASE58.indexOf(ch);
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[out.length - 1 - i] = bytes[i];
  return out;
}

function rotr(n, x) {
  return (x >>> n) | (x << (32 - n));
}

function sha256(bytes) {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const bitLen = bytes.length * 8;
  const withPad = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  withPad.set(bytes);
  withPad[bytes.length] = 0x80;
  new DataView(withPad.buffer).setUint32(withPad.length - 4, bitLen);
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const view = new DataView(withPad.buffer);
  for (let i = 0; i < withPad.length; i += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(i + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(7, w[t - 15]) ^ rotr(18, w[t - 15]) ^ (w[t - 15] >>> 3);
      const s1 = rotr(17, w[t - 2]) ^ rotr(19, w[t - 2]) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((n, i) => outView.setUint32(i * 4, n));
  return out;
}

function networkFromHrp(hrp) {
  if (hrp === 'bc') return 'mainnet';
  if (hrp === 'tb') return 'signet/testnet';
  if (hrp === 'bcrt') return 'regtest';
  return null;
}

function networkFromBase58(version) {
  if (version === 0x00 || version === 0x05) return 'mainnet';
  if (version === 0x6f || version === 0xc4) return 'signet/testnet';
  return null;
}

export function classifyAddressPrefix(value) {
  const text = String(value ?? '').trim();
  if (!text) return { ok: false, network: null, reason: 'empty address' };
  const lower = text.toLowerCase();
  if (lower.startsWith('bc1')) return { ok: true, network: 'mainnet', kind: 'bech32' };
  if (lower.startsWith('tb1')) return { ok: true, network: 'signet/testnet', kind: 'bech32' };
  if (lower.startsWith('bcrt1')) return { ok: true, network: 'regtest', kind: 'bech32' };
  if (/^[13]/.test(text)) return { ok: true, network: 'mainnet', kind: 'base58' };
  if (/^[mn2]/.test(text)) return { ok: true, network: 'signet/testnet', kind: 'base58' };
  return { ok: false, network: null, reason: 'unrecognized address prefix' };
}

export function checkAddress(value) {
  const text = String(value ?? '').trim();
  const prefix = classifyAddressPrefix(text);
  if (!prefix.ok) return { ok: false, network: null, reason: prefix.reason || 'invalid address' };

  if (prefix.kind === 'bech32') {
    const decoded = decodeBech32(text);
    if (!decoded) return { ok: false, network: prefix.network, reason: 'invalid bech32 address' };
    const network = networkFromHrp(decoded.hrp);
    if (!network) return { ok: false, network: prefix.network, reason: 'unrecognized address prefix' };
    return { ok: true, network, kind: decoded.version === 0 ? 'witness-v0' : `witness-v${decoded.version}` };
  }

  const raw = base58Decode(text);
  if (!raw || raw.length !== 25) return { ok: false, network: prefix.network, reason: 'invalid base58 address' };
  const payload = raw.slice(0, 21);
  const checksum = raw.slice(21);
  const digest = sha256(sha256(payload));
  for (let i = 0; i < 4; i++) {
    if (digest[i] !== checksum[i]) return { ok: false, network: prefix.network, reason: 'invalid base58 checksum' };
  }
  const network = networkFromBase58(raw[0]);
  if (!network) return { ok: false, network: prefix.network, reason: 'unrecognized address version' };
  return { ok: true, network, kind: raw[0] === 0x05 || raw[0] === 0xc4 ? 'p2sh' : 'p2pkh' };
}
