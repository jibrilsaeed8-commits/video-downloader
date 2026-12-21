/**
 * xml-lite.js — a forgiving XML reader with no DOM, for DASH manifests: it runs
 * in the service worker (no DOMParser there), the offscreen document and node
 * tests alike.
 */

// =============================================================================
// XML
// =============================================================================

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    const v = ENTITIES[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** `mpd:Period` → `Period`. */
const localName = (n) => n.slice(n.indexOf(':') + 1);

const isSpace = (c) => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f';

/**
 * Attributes of a start tag, one pass (a regex here backtracks badly on long
 * unquoted or unclosed values). Unquoted values run to the next space.
 */
function readAttrs(rest, attrs) {
  const n = rest.length;
  let i = 0;
  while (i < n) {
    while (i < n && isSpace(rest[i])) i++;
    const nameStart = i;
    while (i < n && !isSpace(rest[i]) && rest[i] !== '=') i++;
    const name = rest.slice(nameStart, i);
    while (i < n && isSpace(rest[i])) i++;
    if (rest[i] !== '=') continue; // a name with no value
    i++;
    while (i < n && isSpace(rest[i])) i++;
    let value;
    const q = rest[i];
    if (q === '"' || q === "'") {
      const e = rest.indexOf(q, i + 1);
      value = rest.slice(i + 1, e < 0 ? n : e);
      i = e < 0 ? n : e + 1;
    } else {
      const s = i;
      while (i < n && !isSpace(rest[i])) i++;
      value = rest.slice(s, i);
    }
    if (name) attrs[localName(name)] = decode(value);
  }
}

/**
 * A forgiving XML tokenizer: elements, attributes, text. Prefixes are dropped
 * from element and attribute names; `<?…?>`, comments and `<!DOCTYPE>` are
 * skipped; CDATA is text.
 * @param {string} text
 * @returns {{name: string, attrs: object, children: object[], text: string}} a `#root` node
 */
export function parseXml(text) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const top = stack[stack.length - 1];
    const lt = text.indexOf('<', i);
    if (lt < 0) { top.text += decode(text.slice(i)); break; }
    if (lt > i) top.text += decode(text.slice(i, lt));
    if (text.startsWith('<!--', lt)) {
      const e = text.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const e = text.indexOf(']]>', lt + 9);
      top.text += text.slice(lt + 9, e < 0 ? n : e);
      i = e < 0 ? n : e + 3;
      continue;
    }
    const c1 = text[lt + 1];
    if (c1 === '?' || c1 === '!') {
      const e = text.indexOf('>', lt + 2);
      i = e < 0 ? n : e + 1;
      continue;
    }
    if (c1 === '/') {
      const e = text.indexOf('>', lt + 2);
      const name = localName(text.slice(lt + 2, e < 0 ? n : e).trim());
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) { stack.length = k; break; }
      }
      i = e < 0 ? n : e + 1;
      continue;
    }
    // Start tag: find its '>' outside quoted attribute values.
    let j = lt + 1;
    let quote = null;
    for (; j < n; j++) {
      const c = text[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    let body = text.slice(lt + 1, j);
    const selfClosing = body.endsWith('/');
    if (selfClosing) body = body.slice(0, -1);
    const m = /^\s*([^\s/>]+)/.exec(body);
    i = j + 1;
    if (!m) continue;
    const node = { name: localName(m[1]), attrs: {}, children: [], text: '' };
    readAttrs(body.slice(m[0].length), node.attrs);
    top.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

const child = (node, name) => (node && node.children.find((c) => c.name === name)) || null;
const kids = (node, name) => (node ? node.children.filter((c) => c.name === name) : []);

function hasDescendant(node, name) {
  for (const c of node.children) if (c.name === name || hasDescendant(c, name)) return true;
  return false;
}

export { child, kids, hasDescendant };
