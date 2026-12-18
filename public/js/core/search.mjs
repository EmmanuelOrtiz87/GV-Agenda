function normalize(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function oneEditApart(left, right) {
  if (left === right) return true;
  if (Math.abs(left.length - right.length) > 1) return false;
  let a = 0;
  let b = 0;
  let edits = 0;
  while (a < left.length && b < right.length) {
    if (left[a] === right[b]) {
      a++;
      b++;
      continue;
    }
    if (++edits > 1) return false;
    if (left.length === right.length) {
      if (left[a + 1] === right[b] && left[a] === right[b + 1]) {
        a += 2;
        b += 2;
      } else {
        a++;
        b++;
      }
    } else if (left.length > right.length) {
      a++;
    } else {
      b++;
    }
  }
  return edits + Number(a < left.length || b < right.length) <= 1;
}

export function matchSearch(query, value) {
  const normalizedQuery = normalize(query);
  const normalizedValue = normalize(value);
  if (!normalizedQuery || !normalizedValue) return null;
  if (normalizedValue.includes(normalizedQuery)) return { approximate: false };

  const haystack = normalizedValue.split(' ');
  let approximate = false;
  for (const word of normalizedQuery.split(' ')) {
    if (haystack.some((candidate) => candidate.includes(word))) continue;
    if (word.length < 4 || !haystack.some((candidate) =>
      candidate.length >= 4 && oneEditApart(word, candidate))) return null;
    approximate = true;
  }
  return { approximate };
}
