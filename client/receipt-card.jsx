/** Redacted Obsidian Dark Run Receipt SVG generator (840x440) + PNG/SVG preview & export modal. */
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { createT, normalizeLocale } from './i18n.js'
import { Btn, cpText, Glyph, Tabs } from './icons.jsx'

const GRN = '#34d399', AMB = '#fbbf24', RED = '#f87171', MUT = '#8f96a3', FAIL = /fail|time|err/
const ENG = Object.fromEntries('claude:Claude:#d97757 codex:Codex:#10a37f agy:AGY:#4285f4 gemini:AGY:#4285f4 opencode:OpenCode:#7c5cff pi:Pi:#0ea5e9 cursor:Cursor:#8b5cf6 dsh:DSH:#3b82f6 shell:Shell:#9ca3af'.split(' ').map((x) => { const [k, l, c] = x.split(':'); return [k, [l, c]] }))
const N = (v) => (Number(v) > 0 ? Math.floor(Number(v)) : 0)
const K = (n) => (n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : String(n))
const CJK = /[\u2e80-\u9fff\uf900-\uffef]/

export const escapeXml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export function sanitizeReceiptText(raw, fallback = 'Fleet Run', maxLen = 42) {
  const s = String(raw ?? '').replace(/[\x00-\x1f\x7f`]+/g, ' ')
    .replace(/(?:https?|ssh|file):\/\/\S+|git@\S+/gi, ' ')
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|xox[baprs]|AIza|AKIA|DSHF1|eyJ)[-_A-Za-z0-9.=]{6,}\b/g, ' ')
    .replace(/\bBearer\s+\S+|\b(?:token|secret|password|passwd|api[_-]?key|auth)\s*[:=]\s*\S+/gi, ' ')
    .replace(/\b[A-Za-z]:[\\/][^\s"'<>|,;)]*|\\\\[^\s"'<>|,;)]+/g, ' ')
    .replace(/(?:~\/|\/(?:Users|home|tmp|var|private|etc|opt|usr|Volumes|mnt|root|srv|bin|sbin|Applications|Library)\b)[^\s"'<>|,;)]*/gi, ' ')
    .replace(/(?:^|[\s([{"'])(?:\/(?:[\w.@+-]+\/)+[\w.@+-]*|(?:\.{1,2}\/)+(?:[\w.@+-]+\/?)+)|\b[\w.-]+\/[\w./-]+\.[A-Za-z0-9]{1,8}\b/g, ' ')
    .replace(/\s+/g, ' ').trim()
  return !s ? fallback : s.length > maxLen ? `${s.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…` : s
}

const cw = (c, p) => (CJK.test(c) ? p * 1.68 : p)
const W = (s, p = 7.2) => Math.ceil([...String(s || '')].reduce((w, c) => w + cw(c, p), 0))
function fit(s, max, p = 7.2) {
  const str = String(s || '')
  if (W(str, p) <= max) return str
  let o = '', w = p
  for (const c of str) { const d = cw(c, p); if (w + d > max) break; o += c; w += d }
  return `${o.trimEnd()}…`
}
function durOf(r) {
  const ms = Number(r?.elapsedMs) >= 0 ? Number(r.elapsedMs) : (Number(r?.updatedAt) > Number(r?.createdAt) ? Number(r.updatedAt) - Number(r.createdAt) : 0)
  if (ms >= 36e5) return `${Math.floor(ms / 36e5)}h ${String(Math.floor((ms % 36e5) / 6e4)).padStart(2, '0')}m`
  if (ms >= 6e4) return `${Math.floor(ms / 6e4)}m ${String(Math.floor((ms % 6e4) / 1e3)).padStart(2, '0')}s`
  return ms >= 1e3 ? `${(ms / 1e3).toFixed(ms < 1e4 ? 1 : 0)}s` : ms > 0 ? `${Math.round(ms)}ms` : (Number(r?.createdAt) > 0 && Number(r?.updatedAt) > 0 ? '<1s' : '—')
}
const rr = (x, y, w, h, r, f, s) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"${f ? ` fill="${f}"` : ''}${s ? ` stroke="${s}"` : ''}/>`
const cc = (x, y, r, f) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}"/>`
const tx = (x, y, s, a = '') => `<text x="${x}" y="${y}"${a}>${escapeXml(s)}</text>`
const pill = (x, y, w, h, bg, bd, fg, s) => `${rr(x, y, w, h, h / 2, bg, bd)}${tx(x + w / 2, y + h * 0.66, s, ` class="p" fill="${fg}"`)}`
const kpi = (x, l, b, s, sc = MUT) => `<rect x="${x}" y="166" width="180" height="96" rx="12" class="b"/>${tx(x + 16, 190, l, ' class="m k"')}${b}${tx(x + 16, 248, s, ` class="s" fill="${sc}"`)}`

export function buildReceiptSvg(run, locale = 'en') {
  const tr = createT(normalizeLocale(locale)), ar = run?.mode === 'arena', ls = Array.isArray(run?.lanes) ? run.lanes : [], sum = run?.summary || {}
  const title = fit(sanitizeReceiptText(run?.title, tr('rcd'), 56), 760, 14.5), tot = N(sum.total) || ls.length
  const done = N(sum.done) || ls.filter((l) => /done/.test(`${l?.attention}${l?.status}${l?.state}`)).length
  const sumL = (f) => ls.reduce((n, l) => n + N(f(l)), 0)
  const files = N(sum.changedFiles) || sumL((l) => l?.scorecard?.filesChanged ?? l?.diffSummary?.changedCount ?? l?.diffSummary?.files)
  const add = N(sum.added) || sumL((l) => l?.scorecard?.insertions ?? l?.diffSummary?.added)
  const rem = N(sum.removed) || sumL((l) => l?.scorecard?.deletions ?? l?.diffSummary?.removed)
  const cols = N(sum.collisions ?? run?.collisions?.length), dur = durOf(run)

  let vP = 0, vF = 0
  const engs = new Map()
  const safe = ls.map((l, i) => {
    const [eL, eC] = ENG[String(l?.kind || '').toLowerCase()] || ['Agent', '#9ca3af']
    engs.set(eL, eC)
    const vs = String(l?.scorecard?.verifyStatus || l?.verify?.status || 'idle').toLowerCase()
    if (vs === 'pass') vP++; else if (FAIL.test(vs)) vF++
    return { nm: sanitizeReceiptText(l?.name, `lane-${i + 1}`, 16), eC, vs, w: Boolean(ar && run?.winnerLaneId && l?.id === run.winnerLaneId), d: l?.state === 'discarded' }
  })
  const vT = vP + vF, winL = safe.find((l) => l.w), mLbl = ar ? 'Best-of-N Arena' : tr('prm'), shown = safe.slice(0, 6)
  const cLbl = cols ? tr('rcn', { n: cols }) : tr('rcc0'), cFg = cols ? AMB : GRN
  const vCol = !vT ? MUT : !vF ? GRN : vP ? AMB : RED
  const cW = W(cLbl, 6.8) + 26, mW = W(mLbl, 6.8) + 24, cX = 804 - cW, mX = cX - mW - 8

  let ex = 788
  const chips = [...engs.entries()].reverse().map(([l, c]) => {
    const w = W(l, 6.5) + 24; ex -= w + 6
    return `${rr(ex + 6, 294, w, 22, 11, '#181b24', '#282d3b')}${cc(ex + 17, 305, 3.5, c)}${tx(ex + 25, 309, l, ' class="c"')}`
  }).join('')
  const lW = Math.min(180, Math.floor((736 - Math.max(0, shown.length - 1) * 8) / Math.max(1, shown.length)))
  const pills = shown.map((l, i) => {
    const x = 52 + i * (lW + 8), vd = l.vs === 'pass' ? GRN : FAIL.test(l.vs) ? RED : '#4b5563'
    return `<g opacity="${l.d ? '.52' : '1'}">${rr(x, 328, lW, 32, 8, l.w ? '#16a34a1c' : '#161922', l.w ? '#34d39988' : '#252a38')}${cc(x + 14, 344, 4, l.eC)}${tx(x + 25, 348, fit(l.nm, Math.max(36, lW - 40), 7), ` class="m s" font-weight="600" fill="${l.w ? '#ecfdf5' : '#e5e7eb'}"`)}${cc(x + lW - 12, 344, 3, vd)}</g>`
  }).join('')

  const wLbl = winL ? tr('rwo', { x: winL.nm }) : '', wW = wLbl ? W(wLbl, 6.8) + 26 : 0
  const sub = `${tr('rcls', { n: tot })}  ·  ${tr('rckt')} ${dur}`, wX = Math.min(804 - wW, 36 + W(sub, 7.6) + 20)
  const dStr = `+${K(add)} / -${K(rem)}`, dFs = dStr.length > 13 ? 16 : dStr.length > 10 ? 19 : 22

  return `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="440" viewBox="0 0 840 440"><defs><radialGradient id="g" cx="12%" cy="6%" r="65%"><stop offset="0%" stop-color="${ar ? '#8b5cf6' : '#3b82f6'}" stop-opacity=".22"/><stop offset="100%" stop-color="#0b0c10" stop-opacity="0"/></radialGradient><style>svg{font-family:system-ui,-apple-system,sans-serif}.m{font-family:ui-monospace,Menlo,monospace}.b{fill:#12141b;stroke:#222633}.k{font-size:10.5px;font-weight:600;fill:${MUT}}.v{font-size:25px;font-weight:700}.s{font-size:11.5px}.c{font-size:11px;font-weight:600;fill:#d1d5db}.p{font-size:11.5px;font-weight:600;text-anchor:middle}.t{font-size:26px;font-weight:700;fill:#f9fafb}.u{font-size:12.5px;fill:#9ca3af}.f{font-size:11px;fill:#6b7280}</style></defs>${rr('.5', '.5', 839, 439, 18, '#0b0c10', '#262934')}${rr(1, 1, 838, 438, 17.5, 'url(#g)')}${rr(36, 30, 28, 28, 7, '#151924', '#2a3245')}<path d="M50 37l6.5 3.7v7.6L50 52l-6.5-3.7v-7.6Z" fill="none" stroke="#60a5fa" stroke-width="1.8" stroke-linejoin="round"/>${tx(74, 49, 'dsh-fleet', ' font-size="15" font-weight="700" fill="#f4f5f7"')}${tx(148, 49, `·  ${tr('rctt').toUpperCase()}`, ' class="m k" letter-spacing=".8"')}${pill(mX, 31, mW, 26, ar ? '#7c3aed2e' : '#2563eb2b', ar ? '#8b5cf666' : '#60a5fa55', ar ? '#c4b5fd' : '#93c5fd', mLbl)}${pill(cX, 31, cW, 26, cols ? '#d9770629' : '#16a34a26', cols ? '#fbbf2455' : '#34d39955', cFg, cLbl)}${tx(36, 112, title, ' class="t"')}${tx(36, 140, sub, ' class="u"')}${wLbl ? pill(wX, 123, wW, 24, '#16a34a26', '#34d39966', GRN, wLbl) : ''}${kpi(36, tr('rckl'), tx(52, 226, `${done}/${tot}`, ' class="m v" fill="#f4f5f7"'), tr('rcls', { n: tot }))}${kpi(232, tr('rtd').toUpperCase(), `<text x="248" y="226" class="m" font-size="${dFs}" font-weight="700"><tspan fill="${GRN}">+${K(add)}</tspan><tspan fill="#4b5563"> / </tspan><tspan fill="${RED}">-${K(rem)}</tspan></text>`, tr('fl', { n: files }))}${kpi(428, tr('rvb').toUpperCase(), tx(444, 226, vT ? `${vP}/${vT}` : '—', ` class="m v" fill="${vCol}"`), vT ? tr('rcvs', { p: vP, f: vF }) : tr('rcvn'))}${kpi(624, tr('rckt'), tx(640, 226, dur, ' class="m v" fill="#f4f5f7"'), cLbl, cFg)}${rr(36, 280, 768, 94, 12, '#101218', '#1f2330')}${tx(52, 309, tr('rceg'), ' class="m k"')}${chips}${pills}<line x1="36" y1="392" x2="804" y2="392" stroke="#1e222d"/>${tx(36, 418, tr('rcrd'), ' class="f"')}${tx(804, 418, 'github.com/yeisme/dsh-fleet', ' text-anchor="end" class="m u" font-weight="600"')}</svg>`
}

const dlBlob = (b, n) => { const u = URL.createObjectURL(b), a = Object.assign(document.createElement('a'), { href: u, download: n }); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 999) }

export function ReceiptModal({ run, locale, store, onClose }) {
  const [cardLang, setCardLang] = useState(normalizeLocale(locale)), [busy, setBusy] = useState(false), [url, setUrl] = useState('')
  const tr = createT(locale), svg = useMemo(() => buildReceiptSvg(run, cardLang), [run, cardLang])
  const svgBlob = () => new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
  useEffect(() => { setCardLang(normalizeLocale(locale)) }, [locale])
  useEffect(() => { const h = (e) => e.key === 'Escape' && onClose?.(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h) }, [onClose])
  useEffect(() => {
    if (typeof URL?.createObjectURL !== 'function') return
    const u = URL.createObjectURL(svgBlob())
    setUrl(u); return () => URL.revokeObjectURL(u)
  }, [svg])

  const slug = sanitizeReceiptText(run?.title, 'fleet-run', 32).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-').replace(/^-+|-+$/g, '') || 'fleet-run'
  const cpSvg = () => void cpText(svg).then(() => store.toast(tr('cpX', { x: 'SVG' }), 'ok')).catch(() => store.toast(tr('cpE'), 'err'))
  const dlSvg = () => { dlBlob(svgBlob(), `${slug}-receipt.svg`); store.toast(tr('okD', { x: 'SVG' }), 'ok') }
  const dlPng = () => {
    if (busy || !url) return
    setBusy(true)
    const img = new Image(), fail = () => { setBusy(false); store.toast(tr('rcpe'), 'err') }
    img.onload = () => {
      try {
        const cv = Object.assign(document.createElement('canvas'), { width: 1680, height: 880 }), ctx = cv.getContext('2d')
        ctx.scale(2, 2); ctx.drawImage(img, 0, 0, 840, 440)
        cv.toBlob((b) => (b ? (setBusy(false), dlBlob(b, `${slug}-receipt.png`), store.toast(tr('okD', { x: 'PNG' }), 'ok')) : fail()), 'image/png')
      } catch { fail() }
    }
    img.onerror = fail; img.src = url
  }

  if (!run || !globalThis.document?.body) return null
  return createPortal(
    <div className="f-portal f-bg" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="f-pal f-rcpt" role="dialog" aria-modal="true" aria-label={tr('rctt')}>
        <div className="f-bar p">
          <div className="f-r"><Glyph name="receipt" size={14} /><strong>{tr('rctt')}</strong></div>
          <div className="f-r">
            <Tabs value={cardLang} onChange={setCardLang} items={[['zh', '中文'], ['en', 'English']]} />
            <Btn icon aria-label={tr('cl')} onClick={onClose}><Glyph name="close" size={14} /></Btn>
          </div>
        </div>
        <div className="f-rcpt-bd">{url && <img className="f-rcpt-img" src={url} alt={tr('rctt')} />}</div>
        <div className="f-pkf">
          <span className="f-m f-tr">{tr('rcrd')}</span>
          <div className="f-r">
            {[['copy', 'rccs', cpSvg], ['download', 'rcds', dlSvg], ['download', 'rcpn', dlPng, 1]].map(([ic, k, fn, pri]) => (
              <Btn key={k} pri={!!pri} disabled={!!pri && busy} onClick={fn}><Glyph name={ic} size={12} />{tr(k)}</Btn>
            ))}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
