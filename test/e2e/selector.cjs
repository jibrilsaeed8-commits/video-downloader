// The Playwright-style selectors the e2e cases use, for the Firefox (BiDi)
// driver: plain CSS (with :has()), plus :text("…") and :has-text("…"), which
// keep the elements whose text contains the words (case and spacing ignored).
// Both pseudo-classes act the same here: the cases only use them to pick a
// button or a card by its label.

/**
 * Splits a selector into steps: each step's CSS runs inside every element the
 * step before found (":scope" stands for that element), then its text filter.
 * @returns {{ css: string, text: string|null }[]}
 */
function parseSelector(selector) {
  const steps = [];
  const re = /:(?:has-text|text)\("((?:[^"\\]|\\.)*)"\)/g;
  let rest = selector;
  let m;
  let from = 0;
  let prefix = '';
  while ((m = re.exec(selector))) {
    const css = selector.slice(from, m.index);
    steps.push({ css: (prefix + css).trim() || ':scope', text: m[1].replace(/\\(.)/g, '$1') });
    from = m.index + m[0].length;
    prefix = ':scope';
  }
  rest = selector.slice(from);
  if (!steps.length) return [{ css: selector, text: null }];
  if (rest.trim()) steps.push({ css: prefix + rest.replace(/\s+$/, ''), text: null });
  return steps;
}

/**
 * Runs in the page (sent as source): every element the steps find under root,
 * in document order, without duplicates.
 */
function queryAll(root, steps) {
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  let found = [root];
  for (const step of steps) {
    const next = [];
    for (const el of found) {
      const hits = step.css === ':scope' ? [el] : Array.from(el.querySelectorAll(step.css));
      for (const h of hits) {
        if (step.text !== null && !norm(h.innerText || h.textContent).includes(norm(step.text))) continue;
        if (!next.includes(h)) next.push(h);
      }
    }
    found = next;
  }
  return found;
}

module.exports = { parseSelector, QUERY_SOURCE: queryAll.toString() };
