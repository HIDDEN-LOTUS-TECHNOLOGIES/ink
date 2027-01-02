import { applyScrollRegion } from '../estimate/scrollRegion.js';
import { SAMPLES } from './samples.js';
import { reportJson, validateYaml } from './validate.js';

const $ = (s) => document.querySelector(s);

let lastReport = null;

function h(tag, attrs, text) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  }
  if (text != null) node.textContent = text;
  return node;
}

function setStatus(message, isError) {
  const node = $('#status');
  node.textContent = message;
  node.classList.toggle('error', Boolean(isError));
}

function download(name, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function renderIssues(result) {
  const list = $('#issues');
  list.replaceChildren();
  for (const item of result.errors) {
    const path = item.path ? `${item.path}: ` : '';
    list.append(h('li', { class: 'error' }, `${path}${item.message}`));
  }
  for (const item of result.warnings) {
    const path = item.path ? `${item.path}: ` : '';
    list.append(h('li', { class: 'warn' }, `${path}${item.message}`));
  }
}

function renderTable(result) {
  const body = $('#table');
  body.replaceChildren();
  for (const row of result.rows) {
    const tr = document.createElement('tr');
    const cells = [
      String(row.index + 1),
      row.file || '',
      row.delegate || '',
      row.destination || '',
      row.satpoint || '',
      row.metadataBytes == null ? '' : String(row.metadataBytes),
      row.metadataChunks == null ? '' : String(row.metadataChunks),
      String(row.errors.length),
      String(row.warnings.length),
    ];
    for (const text of cells) tr.append(h('td', null, text));
    body.append(tr);
  }
}

function render(result) {
  lastReport = result;
  $('#download').disabled = false;
  const summary = $('#summary');
  summary.replaceChildren();
  const lines = [
    `${result.entries} ${result.entries === 1 ? 'entry' : 'entries'}`,
    `${result.errorCount} ${result.errorCount === 1 ? 'error' : 'errors'}`,
    `${result.warningCount} ${result.warningCount === 1 ? 'warning' : 'warnings'}`,
  ];
  if (result.mode) lines.unshift(`mode ${result.mode}`);
  summary.append(h('p', null, lines.join(' · ')));
  renderIssues(result);
  renderTable(result);
  if (result.parseError) {
    setStatus(result.parseError.message, true);
    return;
  }
  if (result.errorCount) {
    setStatus(`${result.errorCount} ${result.errorCount === 1 ? 'error blocks' : 'errors block'} this batch. Warnings are informational.`, true);
    return;
  }
  if (result.warningCount) {
    setStatus(`No errors. ${result.warningCount} ${result.warningCount === 1 ? 'warning' : 'warnings'} to review.`, false);
    return;
  }
  setStatus('No errors or warnings.', false);
}

function runValidate() {
  const text = $('#raw').value;
  if (!text.trim()) {
    lastReport = null;
    $('#download').disabled = true;
    $('#summary').replaceChildren();
    $('#issues').replaceChildren();
    $('#table').replaceChildren();
    setStatus('Paste YAML or choose a file.', true);
    return;
  }
  render(validateYaml(text));
}

function loadSample(key) {
  $('#raw').value = SAMPLES[key];
  runValidate();
}

$('#validate').addEventListener('click', runValidate);
$('#sampleSeparate').addEventListener('click', () => loadSample('separate'));
$('#sampleParent').addEventListener('click', () => loadSample('parent'));
$('#sampleErrors').addEventListener('click', () => loadSample('errors'));
$('#download').addEventListener('click', () => {
  if (!lastReport) return;
  download('batch-report.json', `${JSON.stringify(reportJson(lastReport), null, 2)}\n`);
});

$('#file').addEventListener('change', () => {
  const file = $('#file').files && $('#file').files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    $('#raw').value = String(reader.result ?? '');
    runValidate();
  };
  reader.onerror = () => setStatus('Could not read that file.', true);
  reader.readAsText(file);
});

applyScrollRegion($('#tablewrap'), 'Batch entries');
