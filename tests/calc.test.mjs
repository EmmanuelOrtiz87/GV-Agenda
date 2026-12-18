/**
 * Kairós — tests/calc.test.mjs · Parser de la calculadora (D-05).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, formatResult, tokenize } from '../server/calc.mjs';

test('operaciones básicas', () => {
  assert.equal(evaluate('2+3').value, 5);
  assert.equal(evaluate('10-4').value, 6);
  assert.equal(evaluate('6*7').value, 42);
  assert.equal(evaluate('10/4').value, 2.5);
  assert.equal(evaluate('2*3*4').value, 24); // acumulación encadenada
  assert.equal(evaluate('100-20-30').value, 50);
});

test('porcentaje clásico (semántica de calculadora comercial)', () => {
  assert.equal(evaluate('1500+21%').value, 1815);
  assert.equal(evaluate('200-10%').value, 180);
  assert.equal(evaluate('200*15%').value, 30);
  assert.equal(evaluate('50%').value, 0.5);
  assert.equal(evaluate('(1500+21%)*2').value, 3630);
  assert.equal(evaluate('100 + 5%*2').value, 100.1);
});

test('paréntesis y signo', () => {
  assert.equal(evaluate('(2+3)*4').value, 20);
  assert.equal(evaluate('-(2+3)').value, -5);
  assert.equal(evaluate('2*-3').value, -6);
  assert.equal(evaluate('((1+2))').value, 3);
});

test('decimales y formato', () => {
  assert.equal(evaluate('1.5+1.5').value, 3);
  assert.equal(formatResult(3.0000000001), '3');
  assert.equal(formatResult(1815), '1815');
  assert.equal(formatResult(1 / 3), '0.333333');
});

test('errores estructurados sin throw', () => {
  assert.equal(evaluate('10/0').ok, false);
  assert.equal(evaluate('1+').ok, false);
  assert.equal(evaluate('abc').ok, false);
  assert.equal(evaluate('(1+2').ok, false);
  assert.equal(evaluate('1.2.3').ok, false);
  assert.equal(evaluate('').ok, false);
  assert.equal(evaluate('1 2').ok, false); // dos números sin operador
});

test('tokenizer rechaza caracteres raros', () => {
  const r = tokenize('5;ls');
  assert.equal(r.ok, false);
});
