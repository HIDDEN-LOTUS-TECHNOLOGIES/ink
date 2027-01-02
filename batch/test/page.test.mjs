import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('batch page CSP is first, offline, and uses status text', () => {
  const html = read('batch/index.html');
  assert.match(html, /^<!doctype html>\n<html lang="en">\n<head>\n<meta http-equiv="Content-Security-Policy"/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /role="status"/);
  assert.match(html, /Batch manifest validator/);
  assert.match(html, /Supported YAML subset/);
  assert.match(html, /Flow collections, anchors/);
  assert.match(html, /file<\/code> key is optional/);
  assert.doesNotMatch(html, /innerHTML/);
  const js = read('batch/batch.js');
  assert.match(js, /FileReader/);
  assert.match(js, /textContent/);
  assert.doesNotMatch(js, /innerHTML/);
  assert.doesNotMatch(js, /fetch\(/);
});

test('home and sitemap list the batch validator', () => {
  const home = read('index.html');
  const sitemap = read('sitemap.xml');
  assert.match(home, /href="\/batch\/"/);
  assert.match(home, /Batch manifest validator/);
  assert.match(sitemap, /https:\/\/ink\.hiddenlotus\.tech\/batch\//);
  assert.match(sitemap, /https:\/\/ink\.hiddenlotus\.tech\/preflight\//);
  assert.match(home, /<span class="idx">07<\/span>/);
  assert.match(home, /href="\/provenance\/"/);
});
