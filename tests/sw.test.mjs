import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');

test('GV Agenda service worker mantiene cache API versionada y stale-while-revalidate', () => {
  assert.match(source, /const CACHE = 'gvag-v19'/);
  assert.ok(source.includes("'/assets/gv-interactions.css'"));
  assert.ok(source.includes("'/js/core/occurrences.mjs'"));
  assert.match(source, /const API_CACHE = 'gvag-api-v1'/);
  assert.match(source, /'\/js\/core\/natural-event\.mjs'/);
  assert.match(source, /async function staleWhileRevalidateApi\(event\)/);
  assert.match(source, /e\.request\.method === 'GET' && !isExcludedApi\(url\)/);
  assert.match(source, /event\.waitUntil\(refreshApi\(event\.request, cache\)/);
});

test('GV Agenda service worker no cachea endpoints sensibles y limpia tras mutaciones', () => {
  assert.match(source, /const API_CACHE_EXCLUDE = \['\/api\/health', '\/api\/metrics', '\/api\/wa\/', '\/api\/attachments'\]/);
  assert.match(source, /if \(e\.request\.method !== 'GET' && response\.ok\)/);
  assert.match(source, /caches\.delete\(API_CACHE\)/);
  assert.match(source, /error: 'offline'/);
  assert.match(source, /url\.pathname === '\/share-contact'/);
  assert.match(source, /storeSharedContact\(\{ files, text, title, url: sharedUrl \}\)/);
});
