/**
 * kairos-agenda — server/calc.mjs
 *
 * Evaluador de expresiones aritméticas SIN eval (D-05, rev. 2).
 * Tokenizer + descenso recursivo. Soporta + - * / ( ) , decimales, menos
 * unario y porcentaje clásico de calculadora comercial:
 *   1500+21%  → 1815   (21% del operando izquierdo)
 *   200-10%   → 180
 *   200*15%   → 30     (15% = 0.15)
 *   50%       → 0.5
 * El módulo NO está soportado a propósito: el 100% de los cálculos del dominio
 * (ventas, IVA, descuentos, cuotas) usa porcentaje, no módulo.
 */

export function tokenize(input) {
  const tokens = [];
  let i = 0;
  const s = String(input ?? '');
  while (i < s.length) {
    const ch = s[i];
    if (ch === ' ' || ch === '\t') { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      const raw = s.slice(i, j);
      if ((raw.match(/\./g) || []).length > 1) {
        return { ok: false, error: `Número inválido: "${raw}"`, position: i };
      }
      tokens.push({ type: 'num', value: Number(raw) });
      i = j;
      continue;
    }
    if ('+-*/()'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '%') {
      tokens.push({ type: 'pct', value: '%' });
      i++;
      continue;
    }
    if (ch === '×') { tokens.push({ type: 'op', value: '*' }); i++; continue; }
    if (ch === '÷') { tokens.push({ type: 'op', value: '/' }); i++; continue; }
    if (ch === ',') { tokens.push({ type: 'num', value: '.' }); i++; continue; }
    return { ok: false, error: `Carácter no válido: "${ch}"`, position: i };
  }
  return { ok: true, tokens };
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }
  peek() { return this.tokens[this.pos] ?? null; }
  next() { return this.tokens[this.pos++] ?? null; }

  /** expr := term (('+'|'-') term)* — con regla de porcentaje aditivo. */
  parseExpr() {
    let leftVal = this.parseTerm().value;
    for (;;) {
      const tok = this.peek();
      if (!tok || tok.type !== 'op' || (tok.value !== '+' && tok.value !== '-')) break;
      this.next();
      const right = this.parseTerm();
      if (right.pctLiteral) {
        // 1500 + 21%  →  1500 + 1500*21/100
        leftVal = tok.value === '+' ? leftVal + leftVal * right.value : leftVal - leftVal * right.value;
      } else {
        leftVal = tok.value === '+' ? leftVal + right.value : leftVal - right.value;
      }
    }
    return leftVal;
  }

  /** term := factor (('*'|'/') factor)* */
  parseTerm() {
    const first = this.parseFactor();
    let acc = first.value;
    let pctLiteral = first.pctLiteral ?? false;
    for (;;) {
      const tok = this.peek();
      if (!tok || tok.type !== 'op' || (tok.value !== '*' && tok.value !== '/')) break;
      this.next();
      const right = this.parseFactor();
      pctLiteral = false; // un término con * o / ya no es un "porcentaje literal"
      if (tok.value === '*') acc = acc * right.value;
      else {
        if (right.value === 0) throw new CalcError('División por cero.');
        acc = acc / right.value;
      }
    }
    return { value: acc, pctLiteral };
  }

  /** factor := ['-'] primary ['%'] */
  parseFactor() {
    const tok = this.peek();
    if (!tok) throw new CalcError('Expresión incompleta.');
    let sign = 1;
    if (tok.type === 'op' && tok.value === '-') {
      this.next();
      sign = -1;
      const nextTok = this.peek();
      if (!nextTok || !(nextTok.type === 'num' || (nextTok.type === 'op' && nextTok.value === '('))) {
        throw new CalcError('Expresión incompleta.');
      }
    }
    const prim = this.parsePrimary();
    let value = sign * prim.value;
    let pctLiteral = prim.pctLiteral;
    const pct = this.peek();
    if (pct && pct.type === 'pct') {
      this.next();
      value = value / 100;
      pctLiteral = true;
    }
    const after = this.peek();
    if (after && after.type === 'pct') throw new CalcError('"% duplicado no válido.');
    return { value, pctLiteral };
  }

  parsePrimary() {
    const tok = this.next();
    if (!tok) throw new CalcError('Expresión incompleta.');
    if (tok.type === 'num') {
      if (!Number.isFinite(tok.value)) throw new CalcError('Número inválido.');
      return { value: tok.value, pctLiteral: false };
    }
    if (tok.type === 'op' && tok.value === '(') {
      const inner = this.parseExpr();
      const close = this.next();
      if (!close || close.type !== 'op' || close.value !== ')') {
        throw new CalcError('Paréntesis sin cerrar.');
      }
      return { value: inner, pctLiteral: false };
    }
    throw new CalcError('Expresión inválida.');
  }
}

class CalcError extends Error {}

/** Evalúa una expresión. Devuelve {ok, value} | {ok:false, error}. */
export function evaluate(expression) {
  const t = tokenize(expression);
  if (!t.ok) return t;
  if (t.tokens.length === 0) return { ok: false, error: 'Expresión vacía.' };
  try {
    const parser = new Parser(t.tokens);
    const value = parser.parseExpr();
    if (parser.pos < parser.tokens.length) throw new CalcError('Expresión inválida: operadores de más.');
    if (!Number.isFinite(value)) throw new CalcError('Resultado no finito.');
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: err instanceof CalcError ? err.message : 'Expresión inválida.' };
  }
}

/** Formatea resultado: hasta 6 decimales, sin ceros colgantes. */
export function formatResult(value) {
  const rounded = Math.round(value * 1e6) / 1e6;
  return String(rounded);
}
