// Decode an unsigned or signed PSBT, or a raw transaction, for the signet review step.
// Signet addresses only. No network calls.

import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { NET, assertSignetAddress, base64ToBytes, scriptPubKey } from './inscribe.js';

function txidHex(txid) {
  if (!txid) return '';
  if (typeof txid === 'string') return txid;
  return hex.encode(txid);
}

function addressFromScript(script) {
  if (!script) return '';
  try {
    const decoded = btc.OutScript.decode(script);
    const address = btc.Address(NET).encode(decoded);
    return assertSignetAddress(address);
  } catch {
    return '';
  }
}

function loadTx(input) {
  if (input && typeof input === 'object' && typeof input.getInput === 'function') {
    return { tx: input, kind: input.isFinal ? 'tx' : 'psbt' };
  }
  if (input instanceof Uint8Array) {
    if (input.length >= 5 && input[0] === 0x70 && input[1] === 0x73 && input[2] === 0x62 && input[3] === 0x74 && input[4] === 0xff) {
      return { tx: btc.Transaction.fromPSBT(input), kind: 'psbt' };
    }
    return { tx: btc.Transaction.fromRaw(input, { allowUnknownOutputs: true }), kind: 'tx' };
  }
  const text = String(input || '').trim();
  if (!text) throw new Error('Nothing to decode.');
  if (/^[0-9a-fA-F]+$/.test(text) && text.length % 2 === 0) {
    const bytes = hex.decode(text);
    if (bytes.length >= 5 && bytes[0] === 0x70 && bytes[1] === 0x73 && bytes[2] === 0x62 && bytes[3] === 0x74 && bytes[4] === 0xff) {
      return { tx: btc.Transaction.fromPSBT(bytes), kind: 'psbt' };
    }
    return { tx: btc.Transaction.fromRaw(bytes, { allowUnknownOutputs: true }), kind: 'tx' };
  }
  return { tx: btc.Transaction.fromPSBT(base64ToBytes(text)), kind: 'psbt' };
}

function inputAmount(tx, index) {
  const input = tx.getInput(index);
  if (input.witnessUtxo?.amount != null) return BigInt(input.witnessUtxo.amount);
  if (input.nonWitnessUtxo) {
    try {
      const prev = btc.Transaction.fromRaw(input.nonWitnessUtxo, { allowUnknownOutputs: true });
      return BigInt(prev.getOutput(input.index).amount);
    } catch {
      return null;
    }
  }
  return null;
}

function inputScript(tx, index) {
  const input = tx.getInput(index);
  if (input.witnessUtxo?.script) return input.witnessUtxo.script;
  if (input.nonWitnessUtxo) {
    try {
      const prev = btc.Transaction.fromRaw(input.nonWitnessUtxo, { allowUnknownOutputs: true });
      return prev.getOutput(input.index).script;
    } catch {
      return null;
    }
  }
  return null;
}

export function decodePsbtOrTx(input) {
  const { tx, kind } = loadTx(input);
  const inputs = [];
  let inputSum = 0n;
  let missingAmount = false;
  for (let i = 0; i < tx.inputsLength; i++) {
    const raw = tx.getInput(i);
    const amount = inputAmount(tx, i);
    const script = inputScript(tx, i);
    if (amount == null) missingAmount = true;
    else inputSum += amount;
    inputs.push({
      txid: txidHex(raw.txid),
      vout: Number(raw.index),
      amount,
      address: addressFromScript(script),
    });
  }
  const outputs = [];
  let outputSum = 0n;
  for (let i = 0; i < tx.outputsLength; i++) {
    const out = tx.getOutput(i);
    const amount = BigInt(out.amount);
    outputSum += amount;
    let address = '';
    try {
      address = tx.getOutputAddress(i, NET) || addressFromScript(out.script);
    } catch {
      address = addressFromScript(out.script);
    }
    if (address) {
      try { address = assertSignetAddress(address); } catch { address = ''; }
    }
    outputs.push({ address, amount, script: out.script });
  }
  let fee = null;
  try {
    fee = tx.fee;
  } catch {
    fee = missingAmount ? null : inputSum - outputSum;
  }
  if (fee == null && !missingAmount) fee = inputSum - outputSum;
  let vsize = null;
  let weight = null;
  try {
    vsize = tx.vsize;
    weight = tx.weight;
  } catch {
    vsize = estimateVsize(tx, inputs, outputs);
  }
  const feeRate = fee != null && vsize > 0 ? Number(fee) / vsize : null;
  return {
    kind,
    signed: Boolean(tx.isFinal),
    inputs,
    outputs,
    fee,
    feeRate,
    vsize,
    weight,
    inputSum: missingAmount ? null : inputSum,
    outputSum,
  };
}

function estimateVsize(tx, inputs, outputs) {
  const inputVb = inputs.reduce((n, _input, i) => {
    const raw = tx.getInput(i);
    const script = raw.witnessUtxo?.script;
    if (script && script[0] === 0x00 && script[1] === 0x14) return n + 68;
    if (script && script[0] === 0x00 && script[1] === 0x20) return n + 57.5;
    if (script && script[0] === 0x51 && script[1] === 0x20) return n + 57.5;
    return n + 68;
  }, 0);
  const outputVb = outputs.reduce((n, output) => {
    const script = output.script;
    if (script && script[0] === 0x51 && script[1] === 0x20) return n + 43;
    if (script && script[0] === 0x00 && script[1] === 0x14) return n + 31;
    return n + 43;
  }, 0);
  return Math.ceil(10.5 + inputVb + outputVb);
}

export function commitMismatches(decoded, plan, { changeAddress } = {}) {
  const mismatches = [];
  if (!decoded || !plan) return ['Review is missing the commit or the plan.'];
  const commit = decoded.outputs[0];
  if (!commit) {
    mismatches.push('Commit has no outputs.');
    return mismatches;
  }
  if (commit.amount !== plan.commitValue) {
    mismatches.push(`Commit amount is ${commit.amount} sats, plan expects ${plan.commitValue}.`);
  }
  const expected = scriptPubKey(plan.commitAddress).script;
  if (!commit.script || commit.script.length !== expected.length || !commit.script.every((b, i) => b === expected[i])) {
    mismatches.push('Commit output does not pay the plan commit address.');
  }
  if (commit.address && commit.address !== plan.commitAddress) {
    mismatches.push(`Commit address is ${commit.address}, plan expects ${plan.commitAddress}.`);
  }
  if (decoded.outputs.length > 2) {
    mismatches.push('Commit has more outputs than the commit and optional change.');
  }
  if (changeAddress && decoded.outputs[1]) {
    if (decoded.outputs[1].address && decoded.outputs[1].address !== changeAddress) {
      mismatches.push(`Change address is ${decoded.outputs[1].address}, expected ${changeAddress}.`);
    }
  }
  if (decoded.fee != null && plan.feeRate != null && decoded.vsize) {
    const minFee = BigInt(Math.ceil(decoded.vsize * plan.feeRate));
    if (decoded.fee < minFee) {
      mismatches.push(`Commit fee is ${decoded.fee} sats, under ${plan.feeRate} sat/vB.`);
    }
  }
  return mismatches;
}

export function formatReview(decoded, { title } = {}) {
  const lines = [];
  if (title) lines.push(title);
  lines.push(decoded.signed ? 'Signed transaction' : 'Unsigned transaction');
  lines.push('Inputs');
  decoded.inputs.forEach((input, i) => {
    const amount = input.amount == null ? 'amount unknown' : `${input.amount} sats`;
    const address = input.address || 'address unknown';
    lines.push(`  ${i + 1}. ${input.txid}:${input.vout}  ${amount}  ${address}`);
  });
  lines.push('Outputs');
  decoded.outputs.forEach((output, i) => {
    const address = output.address || 'script';
    lines.push(`  ${i + 1}. ${address}  ${output.amount} sats`);
  });
  if (decoded.fee != null) {
    const rate = decoded.feeRate == null ? '' : ` (${decoded.feeRate.toFixed(2)} sat/vB)`;
    lines.push(`Fee ${decoded.fee} sats${rate}`);
  } else {
    lines.push('Fee unknown');
  }
  return lines.join('\n');
}
