import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchSearch } from '../public/js/core/search.mjs';

test('global search is literal, case-insensitive, and accent-insensitive', () => {
  const hit = matchSearch('maria perez', 'María Pérez · clienta');
  assert.ok(hit);
  assert.equal(hit.approximate, false);
  assert.equal(matchSearch('PEREZ', 'María Pérez')?.approximate, false);
});

test('global search tolerates a one-letter typo and adjacent transposition', () => {
  assert.equal(matchSearch('marai', 'Maria Perez')?.approximate, true);
  assert.equal(matchSearch('presupuesto', 'presupesto cliente')?.approximate, true);
});

test('short queries stay literal to avoid noisy approximate matches', () => {
  assert.equal(matchSearch('ana', 'Ana Lopez')?.approximate, false);
  assert.equal(matchSearch('anb', 'Ana Lopez'), null);
});

test('all query words must match before a result is returned', () => {
  assert.equal(matchSearch('maria proveedor', 'María Pérez'), null);
  assert.ok(matchSearch('maria perez', 'María Pérez'));
});
