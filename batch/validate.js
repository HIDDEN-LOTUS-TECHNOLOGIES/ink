// Validate an `ord wallet batch` YAML document against the handbook schema
// and ord's batch file loader.
// docs.ordinals.com/guides/batch-inscribing.html
// docs.ordinals.com/runes.html
// docs.ordinals.com/inscriptions/metadata.html
// docs.ordinals.com/inscriptions/properties.html
// ord src/wallet/batch/file.rs File::load

import { encodeCbor, tag5Chunks } from '../kit/cbor.js';
import { inscriptionIdProblem, parseCanonicalInscriptionId } from '../kit/inscriptionId.js';
import { checkAddress } from './address.js';
import { parseYaml, YamlError } from './yaml.js';

const MODES = new Set(['same-sat', 'separate-outputs', 'shared-output', 'satpoints']);
const ROOT_KEYS = new Set(['mode', 'parents', 'postage', 'reinscribe', 'sat', 'satpoint', 'etching', 'inscriptions']);
const ENTRY_KEYS = new Set(['file', 'delegate', 'destination', 'metadata', 'metaprotocol', 'satpoint', 'title', 'traits', 'gallery']);
const ETCH_KEYS = new Set(['rune', 'divisibility', 'premine', 'supply', 'symbol', 'terms', 'turbo']);
const TERMS_KEYS = new Set(['amount', 'cap', 'height', 'offset']);
const RANGE_KEYS = new Set(['start', 'end']);
const GALLERY_KEYS = new Set(['id', 'title', 'traits']);
const MAX_SAT = 2099999997690000n;
const SATPOINT_RE = /^([0-9a-fA-F]{64}):([0-9]+):([0-9]+)$/;
const RESERVED_RUNE = 27;

function issue(severity, path, message, extra = {}) {
  return { severity, path, message, ...extra };
}

function isPlainObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function typeName(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'sequence';
  return typeof value;
}

function unknownKeys(obj, allowed, path, errors) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) errors.push(issue('error', path ? `${path}.${key}` : key, `Unknown key "${key}".`));
  }
}

function asInteger(value) {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^[-+]?[0-9]+$/.test(value.trim())) {
    const n = Number(value);
    if (Number.isSafeInteger(n)) return n;
  }
  return null;
}

function parseDecimal(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && /^[-+]?[0-9]+(?:\.[0-9]+)?$/.test(value.trim())) return value.trim();
  return null;
}

function decimalToUnits(text, divisibility) {
  const raw = String(text);
  const neg = raw.startsWith('-');
  const unsigned = raw.replace(/^[-+]/, '');
  const [whole, frac = ''] = unsigned.split('.');
  if (frac.length > divisibility) return { error: `has more than ${divisibility} decimal places` };
  const digits = `${whole}${frac.padEnd(divisibility, '0')}`.replace(/^0+(?=\d)/, '');
  try {
    const units = BigInt(digits || '0');
    return { units: neg ? -units : units };
  } catch {
    return { error: 'is not a decimal amount' };
  }
}

function parseSatpoint(value) {
  if (typeof value !== 'string') return { error: 'satpoint must be text TXID:VOUT:OFFSET' };
  const match = value.trim().match(SATPOINT_RE);
  if (!match) return { error: 'satpoint must be TXID:VOUT:OFFSET' };
  const vout = Number(match[2]);
  const offset = Number(match[3]);
  if (!Number.isSafeInteger(vout) || !Number.isSafeInteger(offset)) return { error: 'satpoint vout or offset is too large' };
  return { txid: match[1].toLowerCase(), vout, offset, text: `${match[1].toLowerCase()}:${vout}:${offset}` };
}

// docs.ordinals.com/runes.html Name: letters A–Z, spacers only between letters.
export function runeNameProblem(value) {
  if (typeof value !== 'string' || !value) return 'rune name must be text';
  if (value !== value.toUpperCase()) return 'rune name letters must be A–Z';
  if (!/^[A-Z•]+$/.test(value)) return 'rune name may contain only A–Z and • spacers';
  if (value.startsWith('•') || value.endsWith('•')) return 'spacers cannot lead or trail a rune name';
  if (value.includes('••')) return 'spacers cannot be repeated';
  const letters = value.replace(/•/g, '');
  if (!letters) return 'rune name needs at least one letter';
  if (letters.length >= RESERVED_RUNE) return 'rune names of 27 or more letters are reserved';
  return '';
}

function checkInscriptionId(value, path, errors) {
  const problem = inscriptionIdProblem(value);
  if (problem) {
    errors.push(issue('error', path, `Invalid inscription id (${problem}). Use txid + "i" + index.`));
    return null;
  }
  return parseCanonicalInscriptionId(value);
}

function cborSafe(value, path, errors) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      errors.push(issue('error', path, 'Metadata number is not finite, so it will not encode as CBOR.'));
      return false;
    }
    return true;
  }
  if (Array.isArray(value)) {
    let ok = true;
    value.forEach((item, i) => {
      if (!cborSafe(item, `${path}[${i}]`, errors)) ok = false;
    });
    return ok;
  }
  if (isPlainObject(value)) {
    let ok = true;
    for (const [key, item] of Object.entries(value)) {
      if (!cborSafe(item, `${path}.${key}`, errors)) ok = false;
    }
    return ok;
  }
  errors.push(issue('error', path, `Metadata value of type ${typeName(value)} will not encode as CBOR.`));
  return false;
}

function tag5Info(metadata, path, errors, warnings) {
  if (metadata === undefined) return { bytes: 0, chunks: 0 };
  if (!cborSafe(metadata, path, errors)) return { bytes: null, chunks: null };
  try {
    const bytes = encodeCbor(metadata);
    const chunks = tag5Chunks(bytes);
    if (bytes.length > 520) {
      warnings.push(issue('warning', path, `Tag 5 metadata is ${bytes.length} bytes and will be split into ${chunks.length} chunks of at most 520 bytes.`));
    }
    return { bytes: bytes.length, chunks: chunks.length };
  } catch (error) {
    errors.push(issue('error', path, `Metadata will not encode as CBOR: ${error instanceof Error ? error.message : String(error)}`));
    return { bytes: null, chunks: null };
  }
}

function checkTraits(traits, path, errors) {
  if (!isPlainObject(traits)) {
    errors.push(issue('error', path, 'traits must be a mapping.'));
    return;
  }
  for (const [name, value] of Object.entries(traits)) {
    const kind = typeName(value);
    const ok = value === null || typeof value === 'boolean' || typeof value === 'string' || (typeof value === 'number' && Number.isInteger(value));
    if (!ok) errors.push(issue('error', `${path}.${name}`, `Trait value must be a bool, integer, null, or text, not ${kind}.`));
  }
}

function checkRange(range, path, errors) {
  if (!isPlainObject(range)) {
    errors.push(issue('error', path, `${path} must be a mapping with optional start and end.`));
    return;
  }
  unknownKeys(range, RANGE_KEYS, path, errors);
  for (const key of ['start', 'end']) {
    if (range[key] == null) continue;
    const n = asInteger(range[key]);
    if (n == null || n < 0) errors.push(issue('error', `${path}.${key}`, `${key} must be a non-negative integer.`));
  }
  const start = asInteger(range.start);
  const end = asInteger(range.end);
  if (start != null && end != null && start > end) {
    errors.push(issue('error', path, 'start is after end.'));
  }
}

function checkEtching(etching, errors, warnings) {
  if (!isPlainObject(etching)) {
    errors.push(issue('error', 'etching', 'etching must be a mapping.'));
    return;
  }
  unknownKeys(etching, ETCH_KEYS, 'etching', errors);
  const runeProblem = runeNameProblem(etching.rune);
  if (runeProblem) errors.push(issue('error', 'etching.rune', runeProblem));
  else {
    const letters = String(etching.rune).replace(/•/g, '');
    if (letters.length < 13) {
      warnings.push(issue('warning', 'etching.rune', `Rune names shorter than 13 letters unlock on a schedule. This name has ${letters.length} letters. This page does not look up the current block height.`));
    }
  }

  const divisibility = asInteger(etching.divisibility);
  if (divisibility == null) errors.push(issue('error', 'etching.divisibility', 'divisibility must be an integer.'));
  else if (divisibility < 0 || divisibility > 38) errors.push(issue('error', 'etching.divisibility', 'divisibility must be between 0 and 38.'));

  if (typeof etching.symbol !== 'string' || [...etching.symbol].length !== 1) {
    errors.push(issue('error', 'etching.symbol', 'symbol must be a single Unicode code point.'));
  }
  if (typeof etching.turbo !== 'boolean') errors.push(issue('error', 'etching.turbo', 'turbo must be true or false.'));

  const premineText = parseDecimal(etching.premine);
  const supplyText = parseDecimal(etching.supply);
  if (premineText == null) errors.push(issue('error', 'etching.premine', 'premine must be a decimal amount.'));
  if (supplyText == null) errors.push(issue('error', 'etching.supply', 'supply must be a decimal amount.'));

  let termsAmount = 0n;
  let termsCap = 0n;
  if (etching.terms != null) {
    if (!isPlainObject(etching.terms)) {
      errors.push(issue('error', 'etching.terms', 'terms must be a mapping.'));
    } else {
      unknownKeys(etching.terms, TERMS_KEYS, 'etching.terms', errors);
      const amountText = parseDecimal(etching.terms.amount);
      if (amountText == null) errors.push(issue('error', 'etching.terms.amount', 'terms.amount must be a decimal amount.'));
      const cap = asInteger(etching.terms.cap);
      if (cap == null || cap < 0) errors.push(issue('error', 'etching.terms.cap', 'terms.cap must be a non-negative integer.'));
      if (etching.terms.height != null) checkRange(etching.terms.height, 'etching.terms.height', errors);
      if (etching.terms.offset != null) checkRange(etching.terms.offset, 'etching.terms.offset', errors);
      if (amountText != null && divisibility != null && divisibility >= 0 && divisibility <= 38) {
        const amountUnits = decimalToUnits(amountText, divisibility);
        if (amountUnits.error) errors.push(issue('error', 'etching.terms.amount', `terms.amount ${amountUnits.error}.`));
        else termsAmount = amountUnits.units;
      }
      if (cap != null && cap >= 0) termsCap = BigInt(cap);
    }
  }

  if (premineText != null && supplyText != null && divisibility != null && divisibility >= 0 && divisibility <= 38) {
    const premine = decimalToUnits(premineText, divisibility);
    const supply = decimalToUnits(supplyText, divisibility);
    if (premine.error) errors.push(issue('error', 'etching.premine', `premine ${premine.error}.`));
    if (supply.error) errors.push(issue('error', 'etching.supply', `supply ${supply.error}.`));
    if (!premine.error && !supply.error) {
      if (premine.units < 0n || supply.units < 0n) errors.push(issue('error', 'etching.supply', 'premine and supply cannot be negative.'));
      // docs.ordinals.com/guides/batch-inscribing.html: supply = premine + terms.cap * terms.amount
      const expected = premine.units + termsCap * termsAmount;
      if (supply.units !== expected) {
        errors.push(issue('error', 'etching.supply', `supply must equal premine + terms.cap * terms.amount.`));
      }
    }
  }
}

function checkDestination(value, path, errors, warnings, networks) {
  if (typeof value !== 'string') {
    errors.push(issue('error', path, 'destination must be a Bitcoin address string.'));
    return;
  }
  const checked = checkAddress(value);
  if (!checked.ok) {
    errors.push(issue('error', path, `Invalid Bitcoin address (${checked.reason}).`));
    return;
  }
  networks.add(checked.network);
  warnings.push(issue('warning', path, `Address prefix is ${checked.network}. This page does not look up the wallet network.`));
}

export function validateBatch(doc) {
  const errors = [];
  const warnings = [];
  const entries = [];
  const networks = new Set();

  if (!isPlainObject(doc)) {
    errors.push(issue('error', '', 'The batch file must be a mapping.'));
    return finish(null, entries, errors, warnings);
  }

  unknownKeys(doc, ROOT_KEYS, '', errors);

  // docs.ordinals.com/guides/batch-inscribing.html inscription modes
  if (typeof doc.mode !== 'string' || !MODES.has(doc.mode)) {
    errors.push(issue('error', 'mode', 'mode must be same-sat, separate-outputs, shared-output, or satpoints.'));
  }
  const mode = typeof doc.mode === 'string' ? doc.mode : null;

  if (doc.parents != null) {
    if (!Array.isArray(doc.parents)) errors.push(issue('error', 'parents', 'parents must be a sequence of inscription ids.'));
    else doc.parents.forEach((id, i) => checkInscriptionId(id, `parents[${i}]`, errors));
  }

  if (doc.postage != null) {
    const postage = asInteger(doc.postage);
    if (postage == null || postage < 0) errors.push(issue('error', 'postage', 'postage must be a non-negative integer number of sats.'));
    else if (postage < 330) warnings.push(issue('warning', 'postage', 'postage is below the 330 sat taproot dust minimum.'));
  }

  if (doc.reinscribe != null && typeof doc.reinscribe !== 'boolean') {
    errors.push(issue('error', 'reinscribe', 'reinscribe must be true or false.'));
  }

  if (doc.sat != null) {
    const sat = typeof doc.sat === 'number' ? doc.sat : asInteger(doc.sat);
    if (sat == null || sat < 0) errors.push(issue('error', 'sat', 'sat must be a non-negative integer.'));
    else if (BigInt(sat) > MAX_SAT) errors.push(issue('error', 'sat', 'sat is past the last satoshi.'));
  }

  let rootSatpoint = null;
  if (doc.satpoint != null) {
    rootSatpoint = parseSatpoint(doc.satpoint);
    if (rootSatpoint.error) errors.push(issue('error', 'satpoint', rootSatpoint.error));
  }

  if (doc.sat != null && doc.satpoint != null) {
    errors.push(issue('error', 'sat', 'batchfile cannot set both `sat` and `satpoint`.'));
  }
  if ((doc.sat != null || doc.satpoint != null) && mode && mode !== 'same-sat') {
    errors.push(issue('error', 'sat', '`sat` or `satpoint` can only be set in `same-sat` mode.'));
  }

  if (doc.etching != null) checkEtching(doc.etching, errors, warnings);

  if (!Array.isArray(doc.inscriptions)) {
    errors.push(issue('error', 'inscriptions', 'inscriptions must be a sequence.'));
    return finish(mode, entries, errors, warnings);
  }
  if (doc.inscriptions.length === 0) {
    errors.push(issue('error', 'inscriptions', 'batchfile must contain at least one inscription.'));
  }

  const seenSatpoints = new Set();
  let anyEntrySatpoint = false;

  doc.inscriptions.forEach((entry, index) => {
    const path = `inscriptions[${index}]`;
    const row = {
      index,
      file: null,
      delegate: null,
      destination: null,
      satpoint: null,
      metadataBytes: 0,
      metadataChunks: 0,
      errors: [],
      warnings: [],
    };
    const entryErrors = [];
    const entryWarnings = [];

    // ord src/wallet/batch/entry.rs: file is Option<PathBuf>.
    // ord src/wallet/batch/file.rs test batchfile_no_delegate_no_file_allowed
    // accepts a bare `-` entry. Delegate-only entries are valid.
    if (entry == null) entry = Object.create(null);
    if (!isPlainObject(entry)) {
      entryErrors.push(issue('error', path, 'Each inscription must be a mapping.'));
      row.errors = entryErrors;
      entries.push(row);
      errors.push(...entryErrors);
      return;
    }

    unknownKeys(entry, ENTRY_KEYS, path, entryErrors);

    if (entry.file == null || entry.file === '') {
      row.file = null;
    } else if (typeof entry.file !== 'string') {
      entryErrors.push(issue('error', `${path}.file`, 'file must be a path string.'));
    } else {
      row.file = entry.file;
    }

    if (entry.delegate != null) {
      const parsed = checkInscriptionId(entry.delegate, `${path}.delegate`, entryErrors);
      if (parsed) row.delegate = parsed.id;
    }

    if (entry.destination != null) {
      row.destination = entry.destination;
      checkDestination(entry.destination, `${path}.destination`, entryErrors, entryWarnings, networks);
      if (mode === 'same-sat' || mode === 'shared-output') {
        entryErrors.push(issue('error', `${path}.destination`, 'individual inscription destinations cannot be set in `shared-output` or `same-sat` mode.'));
      }
    }

    if (entry.metaprotocol != null && typeof entry.metaprotocol !== 'string') {
      entryErrors.push(issue('error', `${path}.metaprotocol`, 'metaprotocol must be text.'));
    }

    if (entry.title != null && typeof entry.title !== 'string') {
      entryErrors.push(issue('error', `${path}.title`, 'title must be text.'));
    }
    if (entry.traits != null) checkTraits(entry.traits, `${path}.traits`, entryErrors);

    if (entry.gallery != null) {
      if (!Array.isArray(entry.gallery)) entryErrors.push(issue('error', `${path}.gallery`, 'gallery must be a sequence.'));
      else {
        const seen = new Set();
        entry.gallery.forEach((item, gi) => {
          const gpath = `${path}.gallery[${gi}]`;
          if (!isPlainObject(item)) {
            entryErrors.push(issue('error', gpath, 'gallery item must be a mapping.'));
            return;
          }
          unknownKeys(item, GALLERY_KEYS, gpath, entryErrors);
          const parsed = checkInscriptionId(item.id, `${gpath}.id`, entryErrors);
          if (parsed) {
            if (seen.has(parsed.id)) entryErrors.push(issue('error', `${gpath}.id`, `duplicate gallery item: ${parsed.id}`));
            seen.add(parsed.id);
          }
          if (item.title != null && typeof item.title !== 'string') entryErrors.push(issue('error', `${gpath}.title`, 'title must be text.'));
          if (item.traits != null) checkTraits(item.traits, `${gpath}.traits`, entryErrors);
        });
      }
    }

    if (entry.satpoint != null) {
      anyEntrySatpoint = true;
      const parsed = parseSatpoint(entry.satpoint);
      if (parsed.error) entryErrors.push(issue('error', `${path}.satpoint`, parsed.error));
      else {
        row.satpoint = parsed.text;
        if (parsed.offset !== 0) entryErrors.push(issue('error', `${path}.satpoint`, '`satpoint` can only be specified for first sat of an output.'));
        if (mode && mode !== 'satpoints') {
          entryErrors.push(issue('error', `${path}.satpoint`, 'specifying `satpoint` in an inscription only works in `satpoints` mode.'));
        }
        if (seenSatpoints.has(parsed.text)) entryErrors.push(issue('error', `${path}.satpoint`, `duplicate satpoint ${parsed.text}`));
        seenSatpoints.add(parsed.text);
      }
    }

    const tag5 = tag5Info(entry.metadata, `${path}.metadata`, entryErrors, entryWarnings);
    row.metadataBytes = tag5.bytes;
    row.metadataChunks = tag5.chunks;

    row.errors = entryErrors;
    row.warnings = entryWarnings;
    entries.push(row);
    errors.push(...entryErrors);
    warnings.push(...entryWarnings);
  });

  if (mode === 'satpoints') {
    if (doc.postage != null) errors.push(issue('error', 'postage', '`postage` cannot be set if in `satpoints` mode.'));
    if (doc.sat != null) errors.push(issue('error', 'sat', '`sat` cannot be set if in `satpoints` mode.'));
    if (doc.satpoint != null) errors.push(issue('error', 'satpoint', '`satpoint` cannot be set if in `satpoints` mode.'));
    doc.inscriptions.forEach((entry, index) => {
      if (!isPlainObject(entry) || entry.satpoint == null) {
        errors.push(issue('error', `inscriptions[${index}].satpoint`, 'satpoints mode needs a satpoint on each entry.'));
      }
    });
  } else if (anyEntrySatpoint) {
    const missing = doc.inscriptions.some((entry) => isPlainObject(entry) && entry.satpoint == null);
    if (missing) errors.push(issue('error', 'inscriptions', 'if `satpoint` is set for any inscription, then all inscriptions need to specify a satpoint.'));
  }

  if (networks.size > 1) {
    errors.push(issue('error', 'destination', `Destinations mix ${[...networks].join(' and ')} prefixes.`));
  }

  return finish(mode, entries, errors, warnings);
}

function finish(mode, entries, errors, warnings) {
  return {
    ok: errors.length === 0,
    mode,
    entries: entries.length,
    errorCount: errors.length,
    warningCount: warnings.length,
    errors,
    warnings,
    rows: entries,
  };
}

export function validateYaml(source) {
  try {
    const doc = parseYaml(source);
    return { parseError: null, ...validateBatch(doc), document: doc };
  } catch (error) {
    const line = error instanceof YamlError ? error.line : 0;
    const message = error instanceof Error ? error.message : String(error);
    return {
      parseError: { line, message },
      ok: false,
      mode: null,
      entries: 0,
      errorCount: 1,
      warningCount: 0,
      errors: [issue('error', '', message, { line })],
      warnings: [],
      rows: [],
      document: null,
    };
  }
}

export function reportJson(result) {
  return {
    ok: result.ok,
    mode: result.mode,
    entries: result.entries,
    errors: result.errors,
    warnings: result.warnings,
    rows: result.rows,
    parseError: result.parseError,
  };
}
