import { hex } from '@scure/base';
import {
  MAX_STANDARD_TX_WEIGHT, NETWORK_NAME, SAFE_STANDARD_TX_WEIGHT,
  assertFeeRate, assertSignetAddress, buildCommitPsbt, buildReveal, createKey,
  finalizeCommitPsbt, inscribeContentTypeForFile, keyFromHex, planFromRecovery, preparePlan,
  recoveryFile, signCommitPsbt, signetUrl, textBody, utxoCreatedByInscription,
} from './inscribe.js';
import { parseMetadataInput, parseMetadataJsonFile } from './metadata.js';
import { commitMismatches, decodePsbtOrTx, formatReview } from './review.js';
import { createWallet } from '../wallet.js';

const STORE = 'ink-signet-funding-v1';
const $ = (s) => document.querySelector(s);
const sats = (n) => `${n.toString()} sats`;

let funding = null;
let plan = null;
let revealKey = null;
let built = null;
let pending = null;
let mode = 'key';
let destTouched = false;
let commitBroadcast = false;
let revealBroadcast = false;
const wallet = createWallet();

function log(msg) {
  const el = $('#log');
  el.textContent = msg;
  el.hidden = !msg;
}

function setBusy(on) {
  document.body.classList.toggle('busy', on);
}

function loadFunding() {
  const saved = localStorage.getItem(STORE);
  if (saved) {
    try { return keyFromHex(saved); } catch { /* replace a corrupt key */ }
  }
  const key = createKey();
  localStorage.setItem(STORE, key.hex);
  return key;
}

function showFunding() {
  $('#addr').textContent = funding.address;
  $('#dest').value = $('#dest').value || funding.address;
  for (const a of document.querySelectorAll('[data-faucet]')) {
    const url = new URL(a.dataset.faucet);
    url.searchParams.set('address', funding.address);
    a.href = url.toString();
  }
}

function currentDelegate() {
  return String($('#delegateId').value || '').trim();
}

function contentFromForm() {
  const file = $('#file').files && $('#file').files[0];
  if (file) {
    if (file.size > MAX_STANDARD_TX_WEIGHT) throw new Error(`File is ${file.size} bytes. A reveal carrying that body is over Bitcoin Core's 400,000 weight-unit standardness cap. ord refuses that reveal unless --no-limit is used.`);
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read the file.'));
      reader.onload = () => resolve({
        body: new Uint8Array(reader.result),
        contentType: inscribeContentTypeForFile(file.name, file.type),
        label: file.name,
      });
      reader.readAsArrayBuffer(file);
    });
  }
  const text = $('#text').value;
  if (!text) {
    // docs.ordinals.com/inscriptions/delegate.html: with Tag 11 the body may be empty.
    if (currentDelegate()) {
      return Promise.resolve({ body: new Uint8Array(), contentType: '', label: 'empty delegate body' });
    }
    throw new Error('Choose a file or type some text.');
  }
  return Promise.resolve({ body: textBody(text), contentType: 'text/plain;charset=utf-8', label: 'typed text' });
}

function downloadJson(name, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function currentMetadata() {
  return parseMetadataInput($('#metadata').value);
}

function showMetadataPreview() {
  const box = $('#metadataPreview');
  const warn = $('#metadataWarn');
  const raw = $('#metadata').value.trim();
  if (!raw) {
    box.hidden = true;
    warn.hidden = true;
    box.textContent = '';
    warn.textContent = '';
    return;
  }
  try {
    const meta = currentMetadata();
    box.hidden = false;
    box.textContent = [
      `CBOR ${meta.hex}`,
      `${meta.byteLength} bytes, ${meta.chunkCount} Tag 5 chunk${meta.chunkCount === 1 ? '' : 's'} of at most 520 bytes`,
      'Decoded preview:',
      meta.text || '(empty)',
    ].join('\n');
    if (meta.warnings.length) {
      warn.hidden = false;
      warn.textContent = meta.warnings.join(' ');
    } else {
      warn.hidden = true;
      warn.textContent = '';
    }
  } catch (err) {
    box.hidden = true;
    warn.hidden = false;
    warn.textContent = err.message || String(err);
  }
}

async function fetchFees() {
  const url = signetUrl('/signet/api/v1/fees/recommended');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Fee API ${res.status}`);
  const data = await res.json();
  const rate = Number(data.halfHourFee || data.fastestFee || data.minimumFee);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('Fee API returned no rate.');
  $('#fee').value = String(rate);
  $('#feeNote').textContent = `Prefilled from mempool.space signet (half hour ${rate} sat/vB).`;
}

function revealPlanText() {
  const metaBytes = plan.metadata ? plan.metadata.length : 0;
  return [
    'Reveal plan',
    `Destination ${plan.destination}`,
    `Postage ${sats(plan.postage)}`,
    `Reveal fee ${sats(plan.revealFee)}`,
    `Metadata ${metaBytes} bytes`,
    `Delegate ${plan.delegate || '(none)'}`,
    `Reveal weight ${plan.revealWeight}`,
  ].join('\n');
}

async function onPrepare() {
  setBusy(true);
  log('');
  try {
    if (mode === 'wallet' && !wallet.connected()) throw new Error('Connect a signet wallet first.');
    const delegate = currentDelegate();
    const content = await contentFromForm();
    const metadata = currentMetadata();
    if (!metadata.ok) throw new Error(metadata.errors[0] || 'Metadata is invalid.');
    if (mode === 'wallet' && !destTouched) $('#dest').value = wallet.connected().ordinalsAddress;
    const dest = assertSignetAddress($('#dest').value);
    const feeRate = assertFeeRate($('#fee').value);
    revealKey = createKey();
    plan = preparePlan({
      body: content.body,
      contentType: content.contentType,
      revealPriv: revealKey.priv,
      dest,
      feeRate,
      metadata: metadata.empty ? undefined : metadata.bytes,
      delegate,
    });
    built = null;
    pending = null;
    commitBroadcast = false;
    revealBroadcast = false;
    $('#commitAddr').textContent = plan.commitAddress;
    $('#need').textContent = `Commit output ${sats(plan.commitValue)} (postage ${sats(plan.postage)} + reveal fee ${sats(plan.revealFee)}). You also need a commit fee, so fund more than that.`;
    const weightNote = $('#weightNote');
    if (plan.revealWeight > SAFE_STANDARD_TX_WEIGHT) {
      weightNote.hidden = false;
      weightNote.textContent = `Reveal weight is ${plan.revealWeight}. That is over the 390,000 safe line and under the 400,000 cap.`;
    } else {
      weightNote.hidden = true;
      weightNote.textContent = '';
    }
    $('#prepareBox').hidden = false;
    $('#reviewBox').hidden = true;
    $('#buildBox').hidden = true;
    $('#broadcastBox').hidden = true;
    $('#broadcast').disabled = true;
    const metaNote = metadata.empty ? 'no Tag 5 metadata' : `${metadata.byteLength} metadata bytes`;
    const delegateNote = plan.delegate ? `delegate ${plan.delegate}` : 'no Tag 11 delegate';
    log(`Envelope ready for ${content.label} (${content.body.length} bytes, ${content.contentType || 'no content type'}, ${metaNote}, ${delegateNote}). Review the commit before signing.`);
  } catch (err) {
    log(err.message || String(err));
  } finally {
    setBusy(false);
  }
}

function onDownload() {
  if (!plan) return;
  const fundingKey = mode === 'wallet' ? undefined : funding;
  downloadJson(`ink-signet-recovery-${plan.commitAddress.slice(0, 12)}.json`, recoveryFile(plan, fundingKey));
  log('Recovery file downloaded. Contains the reveal private key. Anyone with it can spend the commit output.');
}

async function dropInscribed(utxos) {
  const kept = [];
  let skipped = 0;
  for (const u of utxos) {
    if (Number(u.vout) !== 0) {
      kept.push(u);
      continue;
    }
    try {
      const res = await fetch(signetUrl(`/signet/api/tx/${u.txid}/hex`));
      if (!res.ok) {
        kept.push(u);
        continue;
      }
      const text = (await res.text()).trim();
      if (!/^[0-9a-fA-F]+$/.test(text) || text.length % 2) {
        kept.push(u);
        continue;
      }
      if (utxoCreatedByInscription(hex.decode(text), 0)) {
        skipped += 1;
        continue;
      }
    } catch {
      kept.push(u);
      continue;
    }
    kept.push(u);
  }
  return { kept, skipped };
}

async function loadUtxos(address) {
  const res = await fetch(signetUrl(`/signet/api/address/${address}/utxo`));
  if (!res.ok) throw new Error(`UTXO lookup failed (${res.status}).`);
  return res.json();
}

function showReview(decoded, mismatches) {
  $('#reviewCommit').textContent = formatReview(decoded, { title: 'Unsigned commit' });
  $('#reviewPlan').textContent = revealPlanText();
  const box = $('#reviewMismatch');
  if (mismatches.length) {
    box.hidden = false;
    box.textContent = mismatches.join(' ');
    $('#continueBtn').disabled = true;
  } else {
    box.hidden = true;
    box.textContent = '';
    $('#continueBtn').disabled = false;
  }
  $('#continueBtn').textContent = mode === 'wallet' ? 'Continue to wallet' : 'Sign commit';
  $('#reviewBox').hidden = false;
  $('#buildBox').hidden = true;
  $('#broadcast').disabled = true;
}

async function onReview() {
  if (!plan) return;
  setBusy(true);
  log('');
  try {
    let paymentAddress;
    let paymentPubkey;
    let utxos;
    let skipped = 0;
    if (mode === 'wallet') {
      const session = wallet.connected();
      if (!session) throw new Error('Connect a signet wallet first.');
      paymentAddress = assertSignetAddress(session.paymentAddress);
      paymentPubkey = session.paymentPubkey;
      const fetched = await loadUtxos(paymentAddress);
      ({ kept: utxos, skipped } = await dropInscribed(fetched));
    } else {
      paymentAddress = funding.address;
      utxos = await loadUtxos(paymentAddress);
    }
    const psbt = buildCommitPsbt({
      paymentAddress,
      paymentPubkey,
      utxos,
      plan,
    });
    const decoded = decodePsbtOrTx(psbt.psbtBase64);
    const mismatches = commitMismatches(decoded, plan, { changeAddress: paymentAddress });
    pending = { psbt, decoded, skipped, paymentAddress };
    showReview(decoded, mismatches);
    const skippedNote = skipped ? ` Left ${skipped} inscribed output${skipped === 1 ? '' : 's'} unspent.` : '';
    log(`Review the unsigned commit.${skippedNote}`);
  } catch (err) {
    log(err.message || String(err));
  } finally {
    setBusy(false);
  }
}

function showBuilt(commit, reveal, extra) {
  built = { commit, reveal };
  const signedCommit = decodePsbtOrTx(commit.tx);
  const signedReveal = decodePsbtOrTx(reveal.tx);
  const mismatches = commitMismatches(signedCommit, plan, { changeAddress: pending?.paymentAddress });
  $('#signedCommit').textContent = formatReview(signedCommit, { title: 'Signed commit' });
  $('#signedReveal').textContent = [
    formatReview(signedReveal, { title: 'Signed reveal' }),
    revealPlanText(),
  ].join('\n');
  $('#commitHex').value = commit.hex;
  $('#revealHex').value = reveal.hex;
  $('#feeLine').textContent = [
    `Commit ${commit.bytes} bytes, ${commit.vbytes} vB, fee ${sats(commit.fee)}`,
    `Reveal ${reveal.bytes} bytes, ${reveal.vbytes} vB, fee ${sats(reveal.fee)}`,
    `Postage ${sats(plan.postage)} to ${plan.destination}`,
    changeLine(commit.change),
    extra || '',
    mismatches.length ? mismatches.join(' ') : '',
  ].filter(Boolean).join('\n');
  $('#buildBox').hidden = false;
  $('#broadcast').disabled = mismatches.length > 0;
}

async function onContinue() {
  if (!plan || !pending) return;
  setBusy(true);
  log('');
  try {
    let signed;
    if (mode === 'wallet') {
      const session = wallet.connected();
      if (!session) throw new Error('Connect a signet wallet first.');
      const inputsToSign = pending.psbt.inputs.map((input, index) => ({
        index,
        address: session.paymentAddress,
        publicKey: session.paymentPubkey,
      }));
      log('Waiting for the wallet to sign the commit. It will not broadcast.');
      signed = await wallet.signPsbt(pending.psbt.psbtBase64, inputsToSign, { broadcast: false });
    } else {
      signed = signCommitPsbt(pending.psbt.psbtBase64, funding.priv);
    }
    const commit = finalizeCommitPsbt(signed, plan);
    const reveal = buildReveal({ plan, commitTxid: commit.txid, commitVout: 0, commitValue: plan.commitValue });
    const skippedNote = pending.skipped ? `Left ${pending.skipped} inscribed output${pending.skipped === 1 ? '' : 's'} unspent.` : '';
    showBuilt(commit, reveal, skippedNote);
    log('Commit and reveal are signed. Review them, then broadcast. Nothing has been broadcast yet.');
  } catch (err) {
    log(err.message || String(err));
  } finally {
    setBusy(false);
  }
}

function changeLine(change) {
  return change > 0n ? `Change ${sats(change)} back to the address that funded the commit.` : 'No change output.';
}

async function broadcast(raw) {
  const res = await fetch(signetUrl('/signet/api/tx'), {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: raw,
  });
  const text = (await res.text()).trim();
  if (!res.ok) throw new Error(text || `Broadcast failed (${res.status}).`);
  if (!/^[0-9a-f]{64}$/i.test(text)) throw new Error(text || 'Unexpected broadcast response.');
  return text;
}

async function onBroadcast() {
  if (!built || $('#broadcast').disabled) return;
  setBusy(true);
  try {
    const commitId = await broadcast(built.commit.hex);
    commitBroadcast = true;
    revealBroadcast = false;
    log('Commit is in the mempool. Waiting until it is visible, then broadcasting the reveal.');
    await waitSeen(commitId);
    const revealId = await broadcast(built.reveal.hex);
    revealBroadcast = true;
    showResult(commitId, revealId);
    pollBoth(commitId, revealId);
  } catch (err) {
    log(err.message || String(err));
  } finally {
    setBusy(false);
  }
}

function explorer(txid) {
  return `https://mempool.space/signet/tx/${txid}`;
}

function showResult(commitId, revealId) {
  $('#broadcastBox').hidden = false;
  $('#commitLink').href = explorer(commitId);
  $('#commitLink').textContent = commitId;
  $('#revealLink').href = explorer(revealId);
  $('#revealLink').textContent = revealId;
  $('#insc').textContent = `${revealId}i0`;
}

async function waitSeen(txid) {
  for (let i = 0; i < 20; i++) {
    const res = await fetch(signetUrl(`/signet/api/tx/${txid}/status`));
    if (res.ok) return;
    await sleep(2000);
  }
  throw new Error('Commit was broadcast but mempool.space has not seen it yet. Use Recover stuck reveal after it shows up.');
}

async function pollBoth(commitId, revealId) {
  const status = $('#confirm');
  for (let i = 0; i < 60; i++) {
    const [c, r] = await Promise.all([txStatus(commitId), txStatus(revealId)]);
    status.textContent = `Commit ${c}. Reveal ${r}.`;
    if (c === 'confirmed' && r === 'confirmed') return;
    await sleep(10000);
  }
  status.textContent += ' Still waiting. Signet blocks can be slow. The explorer links stay valid.';
}

async function txStatus(txid) {
  const res = await fetch(signetUrl(`/signet/api/tx/${txid}/status`));
  if (!res.ok) return 'not seen yet';
  const data = await res.json();
  return data.confirmed ? `confirmed in block ${data.block_height}` : 'in mempool';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function onRecover(ev) {
  const file = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  setBusy(true);
  log('');
  try {
    const rec = JSON.parse(await file.text());
    if (rec.network !== NETWORK_NAME) throw new Error('Recovery file is not for signet.');
    const { plan: restored } = planFromRecovery(rec);
    const res = await fetch(signetUrl(`/signet/api/address/${restored.commitAddress}/utxo`));
    if (!res.ok) throw new Error(`Could not load commit UTXOs (${res.status}).`);
    const utxos = await res.json();
    if (!utxos.length) throw new Error('No coins are sitting on the commit address. The commit may not be broadcast yet.');
    const utxo = utxos.find((u) => BigInt(u.value) === BigInt(rec.commitValue)) || utxos[0];
    const reveal = buildReveal({
      plan: restored,
      commitTxid: utxo.txid,
      commitVout: utxo.vout,
      commitValue: BigInt(utxo.value),
    });
    if (reveal.fee <= 0n) throw new Error('Reveal fee is not covered by the commit output.');
    $('#recoverHex').value = reveal.hex;
    $('#recoverMeta').textContent = `Reveal ${reveal.txid}, ${reveal.vbytes} vB, fee ${sats(reveal.fee)}, postage ${sats(reveal.tx.getOutput(0).amount)}.`;
    $('#recoverBox').hidden = false;
    $('#rebroadcast').onclick = async () => {
      setBusy(true);
      try {
        const id = await broadcast(reveal.hex);
        log(`Reveal rebroadcast. ${id}`);
        $('#recoverLink').hidden = false;
        $('#recoverLink').href = explorer(id);
        $('#recoverLink').textContent = id;
        pollBoth(utxo.txid, id);
      } catch (err) {
        log(err.message || String(err));
      } finally {
        setBusy(false);
      }
    };
    log('Reveal rebuilt from the recovery file. Nothing has been broadcast yet.');
  } catch (err) {
    log(err.message || String(err));
  } finally {
    setBusy(false);
  }
}

async function onMetadataFile(ev) {
  const file = ev.target.files && ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = parseMetadataJsonFile(text);
    $('#metadata').value = text;
    showMetadataPreview();
    resetPlan();
    log(`Loaded metadata JSON (${parsed.byteLength} CBOR bytes).`);
  } catch (err) {
    log(err.message || String(err));
  }
}

function resetPlan() {
  plan = null;
  built = null;
  pending = null;
  revealKey = null;
  $('#prepareBox').hidden = true;
  $('#reviewBox').hidden = true;
  $('#buildBox').hidden = true;
  $('#broadcastBox').hidden = true;
  $('#broadcast').disabled = true;
}

function renderWallets() {
  const list = $('#walletList');
  list.replaceChildren();
  const session = wallet.connected();
  for (const w of wallet.list()) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.wallet = w.name;
    btn.textContent = w.installed ? w.name : `${w.name} (not detected)`;
    btn.disabled = !w.installed;
    btn.setAttribute('aria-pressed', String(Boolean(session && session.providerId === w.id)));
    btn.onclick = () => { connectWallet(w.id); };
    list.appendChild(btn);
  }
}

function showSession() {
  const session = wallet.connected();
  const status = $('#walletStatus');
  $('#disconnect').hidden = !session;
  if (!session) {
    status.textContent = 'No wallet connected. Install Xverse or UniSat, switch it to Signet, then choose it above.';
    return;
  }
  const same = session.paymentAddress === session.ordinalsAddress;
  status.textContent = same
    ? `Connected on Signet. This wallet uses one address for payment and the inscription: ${session.paymentAddress}`
    : `Connected on Signet. Payment (funds the commit): ${session.paymentAddress}. Ordinals (receives the inscription): ${session.ordinalsAddress}`;
  if (!destTouched) $('#dest').value = session.ordinalsAddress;
}

async function connectWallet(id) {
  setBusy(true);
  log('');
  try {
    await wallet.connect(id);
    showSession();
    renderWallets();
    resetPlan();
    log('Wallet connected on Signet. The reveal is still signed by a one-time key on this page.');
  } catch (err) {
    showSession();
    log(err.message || String(err));
  } finally {
    setBusy(false);
  }
}

function setMode(next) {
  mode = next;
  $('#keyPanel').hidden = mode !== 'key';
  $('#walletPanel').hidden = mode !== 'wallet';
  $('#modeKey').setAttribute('aria-pressed', String(mode === 'key'));
  $('#modeWallet').setAttribute('aria-pressed', String(mode === 'wallet'));
  if (mode === 'wallet') {
    renderWallets();
    showSession();
    if (!destTouched && wallet.connected()) $('#dest').value = wallet.connected().ordinalsAddress;
  } else if (!destTouched) {
    $('#dest').value = funding.address;
  }
  resetPlan();
}

window.addEventListener('beforeunload', (ev) => {
  if (commitBroadcast && !revealBroadcast) {
    ev.preventDefault();
    ev.returnValue = 'The commit is broadcast and the reveal is not. Leaving now can strand the commit output.';
  }
});

$('#modeKey').onclick = () => { setMode('key'); };
$('#modeWallet').onclick = () => { setMode('wallet'); };
$('#disconnect').onclick = async () => {
  await wallet.disconnect();
  showSession();
  renderWallets();
  if (!destTouched) $('#dest').value = '';
  resetPlan();
  log('Wallet disconnected.');
};

$('#newKey').onclick = () => {
  if (!confirm('Replace the signet throwaway key in this browser? Coins on the old address will not move with it.')) return;
  funding = createKey();
  localStorage.setItem(STORE, funding.hex);
  $('#dest').value = funding.address;
  showFunding();
  resetPlan();
  log('New signet throwaway key. Fund the new address. The old key is no longer stored here.');
};

$('#prepare').onclick = () => { onPrepare(); };
$('#download').onclick = () => { onDownload(); };
$('#reviewBtn').onclick = () => { onReview(); };
$('#continueBtn').onclick = () => { onContinue(); };
$('#broadcast').onclick = () => { onBroadcast(); };
$('#recoverFile').addEventListener('change', onRecover);
$('#file').addEventListener('change', resetPlan);
$('#text').addEventListener('input', resetPlan);
$('#metadata').addEventListener('input', () => { showMetadataPreview(); resetPlan(); });
$('#metadataFile').addEventListener('change', onMetadataFile);
$('#delegateId').addEventListener('input', resetPlan);
$('#dest').addEventListener('input', () => { destTouched = true; });
$('#dest').addEventListener('change', resetPlan);
$('#fee').addEventListener('change', resetPlan);

funding = loadFunding();
showFunding();
renderWallets();
fetchFees().catch((err) => {
  $('#fee').value = '1';
  $('#feeNote').textContent = `Could not read the fee API (${err.message}). Defaulted to 1 sat/vB.`;
});
