/**
 * Ultra-lightweight pure-ANSI SGR screen renderer (zero @xterm/xterm weight).
 * Parses 16-color, bright, 256-color, RGB truecolor, bold, dim, italic, underline, and reset codes.
 */
import React, { useMemo } from 'react'

const ANSI_16 = [
  '#1f2328', '#cf222e', '#1a7f37', '#9a6700',
  '#0969da', '#8250df', '#1b7c83', '#6e7781',
  '#57606a', '#ff6b6b', '#2da44e', '#d4a72c',
  '#218bff', '#a475f9', '#39c5cf', '#d0d7de',
]

function color256(n) {
  if (n < 16) return ANSI_16[n]
  if (n >= 232) {
    const g = 8 + (n - 232) * 10
    return `rgb(${g},${g},${g})`
  }
  const idx = n - 16
  const r = Math.floor(idx / 36)
  const g = Math.floor((idx % 36) / 6)
  const b = idx % 6
  const step = (v) => (v === 0 ? 0 : 55 + v * 40)
  return `rgb(${step(r)},${step(g)},${step(b)})`
}

// Strip non-SGR CSI / OSC sequences while splitting out SGR (`\x1b[...m`)
// eslint-disable-next-line no-control-regex
const TOKEN_RE = /\x1b\[([0-9;]*)m|\x1b\[[0-?]*[ -/]*[@-ln-z~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g

export function parseAnsiSegments(text) {
  const input = String(text || '')
  const out = []
  let style = {}
  let last = 0
  TOKEN_RE.lastIndex = 0
  let match

  while ((match = TOKEN_RE.exec(input)) !== null) {
    if (match.index > last) {
      out.push({ text: input.slice(last, match.index), style: Object.keys(style).length ? { ...style } : null })
    }
    last = TOKEN_RE.lastIndex
    const sgr = match[1]
    if (sgr === undefined) continue // non-SGR escape stripped cleanly

    const codes = sgr === '' ? [0] : sgr.split(';').map((c) => Number(c) || 0)
    for (let i = 0; i < codes.length; i += 1) {
      const c = codes[i]
      if (c === 0) { style = {} }
      else if (c === 1) { style.fontWeight = '600' }
      else if (c === 2) { style.opacity = 0.68 }
      else if (c === 3) { style.fontStyle = 'italic' }
      else if (c === 4) { style.textDecoration = 'underline' }
      else if (c === 22) { delete style.fontWeight; delete style.opacity }
      else if (c === 23) { delete style.fontStyle }
      else if (c === 24) { delete style.textDecoration }
      else if (c >= 30 && c <= 37) { style.color = ANSI_16[c - 30] }
      else if (c === 39) { delete style.color }
      else if (c >= 40 && c <= 47) { style.backgroundColor = ANSI_16[c - 40] }
      else if (c === 49) { delete style.backgroundColor }
      else if (c >= 90 && c <= 97) { style.color = ANSI_16[8 + (c - 90)] }
      else if (c >= 100 && c <= 107) { style.backgroundColor = ANSI_16[8 + (c - 100)] }
      else if ((c === 38 || c === 48) && codes[i + 1] === 5 && codes[i + 2] !== undefined) {
        const col = color256(codes[i + 2])
        if (c === 38) style.color = col
        else style.backgroundColor = col
        i += 2
      } else if ((c === 38 || c === 48) && codes[i + 1] === 2 && codes[i + 4] !== undefined) {
        const col = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`
        if (c === 38) style.color = col
        else style.backgroundColor = col
        i += 4
      }
    }
  }

  if (last < input.length) {
    out.push({ text: input.slice(last), style: Object.keys(style).length ? { ...style } : null })
  }
  return out
}

export function AnsiScreen({ text }) {
  const segments = useMemo(() => parseAnsiSegments(text), [text])
  if (!text) {
    return <div className="df-empty">等待终端画面输出…</div>
  }
  return (
    <pre className="df-ansi-screen">
      {segments.map((seg, i) => (
        seg.style ? <span key={i} style={seg.style}>{seg.text}</span> : seg.text
      ))}
    </pre>
  )
}
