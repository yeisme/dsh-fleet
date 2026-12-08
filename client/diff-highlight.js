/** Zero-dep syntax tokenizer (JS/TS/JSX/JSON/CSS/HTML/Python/Go/Rust/Shell/MD) + Split Diff row builder. */
const EXT = {}
for (const g of 'js:js mjs cjs jsx ts tsx mts cts|json:json jsonc|css:css scss less|html:html htm xml svg vue|py:py pyw|go:go|rs:rs|sh:sh bash zsh env|md:md mdx markdown'.split('|')) {
  const [l, xs] = g.split(':'); for (const x of xs.split(' ')) EXT[x] = l
}
const BASE = 'break case catch class const continue default do else false for if import in return switch true try type while'
const kw = (s) => new Set(`${BASE} ${s}`.split(' '))
const KW = {
  js: kw('async await debugger delete enum export extends finally from function get instanceof interface let new null of private protected public readonly set static super this throw typeof undefined var void with yield'),
  py: kw('False None True and as assert async await def del elif except finally from global is lambda nonlocal not or pass raise with yield'),
  go: kw('chan defer fallthrough func go goto interface map nil package range select struct var'),
  rs: kw('as async await crate dyn enum extern fn impl let loop match mod move mut pub ref self Self static struct super trait unsafe use where'),
  sh: kw('done elif esac export fi function local readonly select set then unset until'),
}
const RE = {
  c: /\/\*.*?(?:\*\/|$)|\/\/.*|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`(?:\\.|[^`\\])*`?|\b(?:0[xX][\da-fA-F_]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b|\b[A-Za-z_$][\w$]*\b/g,
  h: /#.*|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|\b(?:0[xX][\da-fA-F_]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b|\b[A-Za-z_]\w*\b/g,
  json: /"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g,
  css: /\/\*.*?(?:\*\/|$)|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|@[a-zA-Z-]+|--[\w-]+|#[\da-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|s|ms|fr)?\b|[a-zA-Z-]+(?=\s*:)|\.[a-zA-Z_][\w-]*/g,
  html: /<!--.*?(?:-->|$)|<\/?[A-Za-z][\w:-]*|\/?>|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|\b[a-zA-Z_:][\w:.-]*(?=\s*=)/g,
  md: /`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)/g,
}

export function detectLang(filePath) {
  const f = (String(filePath || '').split('/').pop() || '').toLowerCase()
  if (f === 'dockerfile' || f === 'makefile' || f.startsWith('.env')) return 'sh'
  const i = f.lastIndexOf('.')
  return i > 0 ? (EXT[f.slice(i + 1)] || 'plain') : 'plain'
}

function scan(s, re, cls) {
  const out = []
  let last = 0, m
  re.lastIndex = 0
  while ((m = re.exec(s)) !== null) {
    if (m.index > last) out.push({ t: s.slice(last, m.index), c: null })
    const t = m[0], c = cls(t, re.lastIndex)
    if (c || !out.length || out[out.length - 1].c !== null) out.push({ t, c })
    else out[out.length - 1].t += t
    last = re.lastIndex
  }
  if (last < s.length) {
    const tail = s.slice(last)
    if (out.length && out[out.length - 1].c === null) out[out.length - 1].t += tail
    else out.push({ t: tail, c: null })
  }
  return out
}

export function tokenizeLine(line, lang = 'plain') {
  const s = String(line ?? '')
  if (!s) return []
  if (lang === 'plain' || s.length > 600) return [{ t: s, c: null }]
  if (lang === 'md') {
    if (/^\s*#{1,6}\s/.test(s)) return [{ t: s, c: 'k' }]
    if (/^\s*>/.test(s)) return [{ t: s, c: 'c' }]
    return scan(s, RE.md, (t) => (t[0] === '`' ? 's' : t[0] === '*' ? 'k' : 't'))
  }
  if (lang === 'json') return scan(s, RE.json, (t, end) => (t[0] === '"' ? (/^\s*:/.test(s.slice(end)) ? 'p' : 's') : t[0] === 't' || t[0] === 'f' || t[0] === 'n' ? 'k' : 'n'))
  if (lang === 'css') return scan(s, RE.css, (t, end) => (t[0] === '/' ? 'c' : t[0] === '"' || t[0] === "'" ? 's' : t[0] === '@' ? 'k' : t[0] === '.' ? 't' : t[0] === '#' || (t[0] >= '0' && t[0] <= '9') ? 'n' : t.startsWith('--') || /^\s*:/.test(s.slice(end)) ? 'p' : null))
  if (lang === 'html') return scan(s, RE.html, (t) => (t.startsWith('<!--') ? 'c' : t[0] === '<' || t[0] === '/' || t[0] === '>' ? 't' : t[0] === '"' || t[0] === "'" ? 's' : 'p'))
  return scan(s, lang === 'py' || lang === 'sh' ? RE.h : RE.c, (t, end) => {
    const ch = t[0]
    if (ch === '/' || ch === '#') return 'c'
    if (ch === '"' || ch === "'" || ch === '`') return 's'
    if (ch >= '0' && ch <= '9') return 'n'
    if (KW[lang]?.has(t)) return 'k'
    if (s[end] === '(') return 'p'
    return ch >= 'A' && ch <= 'Z' && t.length > 1 ? 't' : null
  })
}

export function buildSplitRows(rows) {
  const out = [], list = Array.isArray(rows) ? rows : []
  for (let i = 0; i < list.length;) {
    const r = list[i]
    if (r.k === 'hunk' || r.k === 'meta') { out.push({ kind: 'full', row: r }); i += 1; continue }
    if (r.k === 'ctx') { out.push({ kind: 'pair', left: r, right: r }); i += 1; continue }
    const dels = [], adds = []
    while (i < list.length && list[i].k === 'del') dels.push(list[i++])
    while (i < list.length && list[i].k === 'add') adds.push(list[i++])
    for (let j = 0, n = Math.max(dels.length, adds.length); j < n; j += 1) out.push({ kind: 'pair', left: dels[j] || null, right: adds[j] || null })
  }
  return out
}
