import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const bytes = (path) => readFileSync(new URL(`../../${path}`, import.meta.url));

function icoPngFrames(blob) {
  assert.equal(blob.readUInt16LE(0), 0);
  assert.equal(blob.readUInt16LE(2), 1);
  const count = blob.readUInt16LE(4);
  const frames = [];
  for (let i = 0; i < count; i++) {
    const at = 6 + 16 * i;
    const size = blob.readUInt32LE(at + 8);
    const start = blob.readUInt32LE(at + 12);
    frames.push(blob.subarray(start, start + size));
  }
  return frames;
}

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('404 uses the site chrome and links home plus the four tools', () => {
  const html = read('404.html');
  assert.match(html, /class="mark" href="\/"/);
  assert.match(html, /assets\/img\/lockup-header\.svg" alt="INK by HLT" width="80" height="34"/);
  assert.doesNotMatch(html, /favicon\.svg/);
  assert.match(html, /href="\/favicon-16\.png"/);
  assert.match(html, /by HLT/);
  assert.match(html, /href="\/lookup\/"/);
  assert.match(html, /href="\/estimate\/"/);
  assert.match(html, /href="\/plan\/"/);
  assert.match(html, /href="\/kit\/"/);
  assert.match(html, /class="skip" href="#content"/);
  assert.match(html, /id="content"/);
  assert.match(html, /That page is not on INK/);
  assert.doesNotMatch(html, /GitHub Pages|Page not found · GitHub/);
  assert.doesNotMatch(html, /\/lab\/signet\//);
  assert.doesNotMatch(html, /width:\s*600px|width:\s*800px/);
});

test('favicon ico frames are the supplied png files', () => {
  const frames = icoPngFrames(bytes('favicon.ico'));
  assert.deepEqual(frames.map((frame) => Buffer.from(frame)), [
    bytes('favicon-16.png'),
    bytes('favicon-32.png'),
  ]);
});

test('header and footer padding beat .wrap, and Load more honors hidden', () => {
  const css = read('assets/ink.css');
  assert.match(css, /header\.wrap\{[^}]*padding:1\.25rem 1\.5rem/);
  assert.match(css, /footer\.wrap\{[^}]*margin-top:5rem/);
  assert.match(css, /footer\.wrap\{[^}]*padding:2rem 1\.5rem/);
  assert.match(css, /\.more\[hidden\]\{display:none\}/);
  assert.match(css, /\.page-title,\.hero h1\{[^}]*clamp\(2rem,5vw,3\.5rem\)/);
  assert.match(css, /input::placeholder,textarea::placeholder\{color:#9aa0a6/);
  assert.doesNotMatch(css, /calc\(88vh - 36rem\)/);
  assert.match(css, /\.dlg td:first-child\{min-width:6rem/);
  assert.match(css, /\.dlg table\{[^}]*border-spacing:\.75rem 0/);
});

test('FUN supply wording names the on-chain total and the indexed count', () => {
  const collections = JSON.parse(read('data/collections.json'));
  const fun = collections.find((row) => row.slug === 'fun');
  const items = JSON.parse(read('data/fun.json'));
  const home = read('assets/ink.js');
  assert.equal(fun.supply, 101);
  assert.equal(fun.onchainSupply, 1000);
  assert.equal(items.length, 101);
  assert.match(fun.blurb, /1,000 photos on-chain/);
  assert.match(fun.blurb, /INK indexes the parent plus FUN! #1 through #100/);
  assert.match(home, /on-chain · INK indexes/);
  assert.match(home, /c\.onchainSupply/);
  for (const row of collections) {
    if (row.slug === 'fun') continue;
    assert.equal(row.onchainSupply, undefined, row.slug);
  }
});

test('homepage tile copy and shared cache buster', () => {
  const home = read('index.html');
  const collection = read('c.html');
  assert.match(home, /Traits and rarity come from curated files on this site/);
  assert.doesNotMatch(home, /read straight from Bitcoin/);
  assert.match(home, /class="page-title"/);
  assert.doesNotMatch(home, /font-size:clamp/);
  assert.match(home, /Look up an inscription by id\. Nothing is written to Bitcoin\./);
  assert.match(home, /Estimate one file or text\. Nothing is signed or broadcast\./);
  assert.match(home, /Estimate a batch of files\. Nothing is signed or broadcast\./);
  assert.match(home, /Check a collection file\. Preview ink rarity in the browser\./);
  assert.match(home, /href="\/provenance\/"/);
  assert.match(home, /<span class="name">Provenance checker<\/span>/);
  assert.match(home, /<span class="idx">06<\/span>/);
  assert.match(home, /<span class="name">Preflight<\/span>/);
  assert.match(home, /href="\/preflight\/"/);
  assert.match(home, /Estimates Tag 17 properties size for a gallery before you inscribe\./);
  assert.match(home, /assets\/img\/lockup-header\.svg" alt="INK by HLT"/);
  assert.match(collection, /assets\/img\/lockup-header\.svg" alt="INK by HLT"/);
  assert.doesNotMatch(home + collection, /favicon\.svg/);
  assert.match(home, /href="favicon-16\.png"/);
  assert.match(home, /ink\.css\?v=e2/);
  assert.match(home, /ink\.js\?v=polish3/);
  assert.match(collection, /ink\.css\?v=e2/);
  assert.match(collection, /ink\.js\?v=polish3/);
  assert.doesNotMatch(home + collection, /\/lab\/signet\//);
  assert.doesNotMatch(collection, /\/preflight\//);
  assert.match(home, /class="skip" href="#content"/);
  assert.match(collection, /id="content"/);
  assert.match(home, /name="description" content="Browse traits and metadata for O\.P\.I\.U\.M\., FUN! and Hidden Lotus Tech ordinals collections\."/);
  assert.match(home, /property="og:url" content="https:\/\/ink\.hiddenlotus\.tech\/"/);
  assert.match(collection, /name="description" content="Browse traits, rarity, and metadata for one ordinals collection\."/);
  assert.match(collection, /property="og:url" content="https:\/\/ink\.hiddenlotus\.tech\/c\.html"/);
});

test('tool pages share the header and do not add a signet lab link', () => {
  for (const path of ['lookup/index.html', 'provenance/index.html', 'estimate/index.html', 'plan/index.html', 'kit/index.html']) {
    const html = read(path);
    assert.match(html, /class="mark" href="\/"/, path);
    assert.match(html, /assets\/img\/lockup-header\.svg" alt="INK by HLT"/, path);
    assert.doesNotMatch(html, /favicon\.svg/, path);
    assert.match(html, /href="\/favicon-16\.png"/, path);
    assert.match(html, /<footer class="wrap">/, path);
    assert.match(html, /ink\.css\?v=e2/, path);
    assert.match(html, /class="page-title"/, path);
    assert.match(html, /class="skip" href="#content"/, path);
    assert.match(html, /id="content"/, path);
    assert.doesNotMatch(html, /href="\/lab\/signet\//, path);
    assert.doesNotMatch(html, /\/preflight\//, path);
    assert.match(html, /Content-Security-Policy/, path);
  }
  assert.match(read('estimate/index.html'), /<details class="formula">/);
  assert.match(read('plan/index.html'), /<details class="formula">/);
  assert.doesNotMatch(read('estimate/index.html'), /<details class="formula"[^>]*\sopen/);
  assert.match(read('estimate/estimate.css'), /#postage,#rate\{max-width:12rem\}/);
  assert.match(read('plan/plan.css'), /#postage,#rate\{max-width:12rem\}/);
  for (const path of ['preflight/index.html', 'kit/merge/index.html']) {
    const html = read(path);
    assert.match(html, /assets\/img\/lockup-header\.svg" alt="INK by HLT"/, path);
    assert.doesNotMatch(html, /favicon\.svg/, path);
    assert.match(html, /href="\/favicon-16\.png"/, path);
    assert.match(html, /ink\.css\?v=e2/, path);
  }
  assert.match(read('kit/kit.css'), /#roundOut:empty/);
  assert.match(read('kit/kit.css'), /text-transform:none/);
});

test('issue lists wrap long inscription ids', () => {
  const css = read('assets/ink.css');
  const rule = css.match(/[^{}]*#issues[^{}]*\{overflow-wrap:anywhere\}/);
  assert.ok(rule, css);
  assert.match(rule[0], /#issues,/);
  assert.match(rule[0], /#issues li/);
  for (const path of ['kit/index.html', 'preflight/index.html']) {
    const html = read(path);
    assert.match(html, /id="issues"/, path);
    assert.match(html, /assets\/ink\.css/, path);
  }
});

test('orphanz card ink sits on a light tile and ordie frames load after insertion', () => {
  const css = read('assets/ink.css');
  const home = read('assets/ink.js');
  assert.match(css, /\.card\.orph \.pv,\.card\.orph \.pv img\{background:#e4dfd4\}/);
  assert.match(css, /#g\.orphanz \.item \.pv\{background:#e4dfd4\}/);
  assert.match(css, /#g\.orphanz \.item \.pv img\{background:transparent;color-scheme:only light\}/);
  assert.match(css, /#g\.orphanz\.glitch-on \.item \.pv\{background:var\(--tile-bg,#e4dfd4\)\}/);
  assert.match(css, /#g\.orphanz\.glitch-on\.dark-tiles \.item \.pv img\{filter:invert\(1\)\}/);
  assert.doesNotMatch(css, /#g\.orphanz \.item \.pv\{background:var\(--tile-bg,#000\)\}/);
  assert.match(home, /dlg\.classList\.toggle\('glitch-on',on\)/);
  const factory = home.slice(home.indexOf('const mkFrame'), home.indexOf('const armFrame'));
  assert.match(factory, /f\.sandbox=SB/);
  assert.match(factory, /f\.loading=lazy\?'lazy':'eager'/);
  assert.doesNotMatch(factory, /\.src=/);
  assert.match(home, /pv\.appendChild\(frame\);\s*armFrame\(frame,id\)/);
  assert.match(home, /new IntersectionObserver/);
  assert.doesNotMatch(home, /previewIO\.unobserve/);
  assert.match(home, /outsideGap\(entry\)>FAR/);
});

test('previews use allow-scripts only and the kit states the parent-spend rule', () => {
  const home = read('assets/ink.js');
  const lookup = read('lookup/lookup.js');
  const kit = read('kit/index.html');
  assert.match(home, /const SB='allow-scripts'/);
  assert.match(lookup, /sandbox: 'allow-scripts'/);
  assert.doesNotMatch(home + lookup, /allow-same-origin/);
  assert.match(kit, /The parent must be spent as an input of the reveal/);
  assert.match(kit, /A gallery does not imply provenance/);
});
