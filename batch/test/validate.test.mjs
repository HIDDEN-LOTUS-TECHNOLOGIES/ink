import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { SAMPLE_ERRORS, SAMPLE_PARENT_METADATA, SAMPLE_SEPARATE_OUTPUTS } from '../samples.js';
import { validateYaml } from '../validate.js';

const dir = new URL('./fixtures/', import.meta.url);
const fixture = (name) => readFileSync(new URL(name, dir), 'utf8');

function result(name) {
  return validateYaml(fixture(name));
}

const PASSES = [
  'pass-mode-separate-outputs.yaml',
  'pass-parents.yaml',
  'pass-postage.yaml',
  'pass-reinscribe.yaml',
  'pass-same-sat.yaml',
  'pass-root-satpoint.yaml',
  'pass-etching.yaml',
  'pass-entry-fields.yaml',
  'pass-satpoints.yaml',
  'pass-gallery.yaml',
  'pass-shared-output.yaml',
  'pass-testnet-destination.yaml',
  'pass-delegate-only.yaml',
  'pass-empty-entry.yaml',
  'handbook-example.yaml',
];

const FAILS = {
  'fail-mode.yaml': /mode must be/,
  'fail-parents.yaml': /Invalid inscription id/,
  'fail-postage.yaml': /postage must be/,
  'fail-reinscribe.yaml': /reinscribe must be/,
  'fail-sat-wrong-mode.yaml': /only be set in `same-sat` mode/,
  'fail-sat-and-satpoint.yaml': /cannot set both `sat` and `satpoint`/,
  'fail-rune-name.yaml': /rune name/,
  'fail-divisibility.yaml': /divisibility must be between 0 and 38/,
  'fail-supply.yaml': /supply must equal/,
  'fail-symbol.yaml': /symbol must be a single Unicode/,
  'fail-terms.yaml': /terms.cap must be/,
  'fail-turbo.yaml': /turbo must be/,
  'fail-file-type.yaml': /file must be a path string/,
  'fail-delegate.yaml': /Invalid inscription id/,
  'fail-destination.yaml': /Invalid Bitcoin address/,
  'fail-destination-same-sat.yaml': /destinations cannot be set in `shared-output` or `same-sat`/,
  'fail-destination-shared-output.yaml': /destinations cannot be set in `shared-output` or `same-sat`/,
  'fail-satpoints-missing.yaml': /satpoints mode needs a satpoint/,
  'fail-satpoint-wrong-mode.yaml': /only works in `satpoints` mode/,
  'fail-satpoint-offset.yaml': /first sat of an output/,
  'fail-satpoints-postage.yaml': /postage` cannot be set if in `satpoints`/,
  'fail-unknown-key.yaml': /Unknown key "mystery"/,
  'fail-wrong-type.yaml': /parents must be a sequence/,
  'fail-metadata-cbor.yaml': /CBOR/,
  'fail-gallery.yaml': /Invalid inscription id/,
  'fail-empty-inscriptions.yaml': /inscriptions must be a sequence|at least one inscription/,
  'fail-network-mix.yaml': /mix mainnet and signet\/testnet/,
};

for (const name of PASSES) {
  test(`passing fixture ${name}`, () => {
    const out = result(name);
    assert.equal(out.parseError, null, out.parseError?.message);
    assert.equal(out.ok, true, JSON.stringify(out.errors, null, 2));
    assert.equal(out.errorCount, 0);
  });
}

for (const [name, pattern] of Object.entries(FAILS)) {
  test(`failing fixture ${name}`, () => {
    const out = result(name);
    assert.equal(out.ok, false);
    const text = [...out.errors.map((e) => e.message), out.parseError?.message || ''].join('\n');
    assert.match(text, pattern);
  });
}

test('handbook example reports Tag 5 size and chunk count', () => {
  const out = result('handbook-example.yaml');
  assert.equal(out.rows.length, 4);
  assert.ok(out.rows[0].metadataBytes > 0);
  assert.equal(out.rows[0].metadataChunks, 1);
  assert.equal(out.rows[1].metadataBytes, 0);
});

test('testnet destination is flagged as signet/testnet without a network lookup', () => {
  const out = result('pass-testnet-destination.yaml');
  assert.equal(out.ok, true);
  assert.match(out.warnings.map((w) => w.message).join('\n'), /signet\/testnet/);
});

test('page samples match their intended results', () => {
  assert.equal(validateYaml(SAMPLE_SEPARATE_OUTPUTS).ok, true);
  assert.equal(validateYaml(SAMPLE_PARENT_METADATA).ok, true);
  assert.equal(validateYaml(SAMPLE_ERRORS).ok, false);
});

test('every schema fixture is listed as pass or fail', () => {
  const names = readdirSync(dir).filter((name) => name.endsWith('.yaml')).sort();
  const listed = [...PASSES, ...Object.keys(FAILS)].sort();
  assert.deepEqual(names, listed);
});

test('parser errors keep a line number', () => {
  const out = validateYaml('mode: separate-outputs\ninscriptions: [\n');
  assert.equal(out.ok, false);
  assert.equal(out.parseError.line, 2);
});
