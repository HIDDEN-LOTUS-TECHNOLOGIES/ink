import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { applyScrollRegion } from '../scrollRegion.js';

test('a scrollable table region is focusable and named', () => {
  const attrs = {};
  const wrap = {
    setAttribute(key, value) { attrs[key] = value; },
  };
  applyScrollRegion(wrap, 'Batch file sizes');
  assert.equal(attrs.tabindex, '0');
  assert.equal(attrs.role, 'region');
  assert.equal(attrs['aria-label'], 'Batch file sizes');
  applyScrollRegion(wrap, 'Inscription size');
  assert.equal(attrs['aria-label'], 'Inscription size');
});

test('plan and estimate call applyScrollRegion', () => {
  const plan = readFileSync(new URL('../../plan/plan.js', import.meta.url), 'utf8');
  const estimate = readFileSync(new URL('../estimate.js', import.meta.url), 'utf8');
  assert.match(plan, /applyScrollRegion\(/);
  assert.match(estimate, /applyScrollRegion\(/);
});
