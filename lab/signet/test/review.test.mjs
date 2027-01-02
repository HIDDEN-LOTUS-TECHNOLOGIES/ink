import assert from 'node:assert/strict';
import test from 'node:test';
import { createKey, preparePlan, buildCommitPsbt, textBody } from '../src/inscribe.js';
import { commitMismatches, decodePsbtOrTx } from '../src/review.js';
import { parseMetadataJson } from '../src/metadata.js';

test('review decoder lists inputs, outputs and fee for a known commit PSBT', () => {
  const funding = createKey();
  const reveal = createKey();
  const metadata = parseMetadataJson('{"foo":"bar"}');
  const plan = preparePlan({
    body: textBody('review'),
    contentType: 'text/plain;charset=utf-8',
    revealPriv: reveal.priv,
    dest: funding.address,
    feeRate: 2,
    metadata: metadata.bytes,
  });
  const utxoTxid = 'cd'.repeat(32);
  const psbt = buildCommitPsbt({
    paymentAddress: funding.address,
    utxos: [{ txid: utxoTxid, vout: 1, value: 200000 }],
    plan,
  });
  const decoded = decodePsbtOrTx(psbt.psbtBase64);
  assert.equal(decoded.inputs.length, 1);
  assert.equal(decoded.inputs[0].txid, utxoTxid);
  assert.equal(decoded.inputs[0].vout, 1);
  assert.equal(decoded.inputs[0].amount, 200000n);
  assert.equal(decoded.inputs[0].address, funding.address);
  assert.equal(decoded.outputs[0].address, plan.commitAddress);
  assert.equal(decoded.outputs[0].amount, plan.commitValue);
  assert.ok(decoded.outputs.length === 1 || decoded.outputs[1].address === funding.address);
  assert.equal(decoded.fee, psbt.fee);
  assert.ok(decoded.fee > 0n);
  assert.deepEqual(commitMismatches(decoded, plan, { changeAddress: funding.address }), []);
});

test('review decoder flags a mismatch with the plan', () => {
  const funding = createKey();
  const reveal = createKey();
  const plan = preparePlan({
    body: textBody('mismatch'),
    contentType: 'text/plain;charset=utf-8',
    revealPriv: reveal.priv,
    dest: funding.address,
    feeRate: 2,
  });
  const psbt = buildCommitPsbt({
    paymentAddress: funding.address,
    utxos: [{ txid: 'ab'.repeat(32), vout: 0, value: 200000 }],
    plan,
  });
  const decoded = decodePsbtOrTx(psbt.psbtBase64);
  const wrong = { ...plan, commitValue: plan.commitValue + 1n, commitAddress: funding.address };
  const mismatches = commitMismatches(decoded, wrong, { changeAddress: funding.address });
  assert.ok(mismatches.length >= 1);
  assert.ok(mismatches.some((line) => /amount|address/i.test(line)));
});
