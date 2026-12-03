import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const stylesDir = new URL('../src/ui/styles/', import.meta.url)
const readCss = (name) => fs.readFileSync(new URL(name, stylesDir), 'utf8')
const listCss = () => fs.readdirSync(stylesDir).filter((file) => file.endsWith('.css')).sort()

test('V13 CSS directory keeps exact 13 CSS files within 200,000 B budget', () => {
  const files = listCss()
  assert.equal(files.length, 13, `expected 13 CSS files, found ${files.length}`)
  const totalBytes = files.reduce(
    (sum, file) => sum + fs.statSync(new URL(file, stylesDir)).size,
    0,
  )
  assert.ok(
    totalBytes <= 200_000,
    `total CSS (${totalBytes} B) exceeds 200,000 B V13 budget`,
  )
})

test('all 13 CSS files contain zero backdrop-filter and zero state-done-* tokens', () => {
  const forbiddenStateDone = ['state', 'done'].join('-')
  for (const file of listCss()) {
    const css = readCss(file)
    assert.doesNotMatch(css, /backdrop-filter/i, `${file} must not use backdrop-filter`)
    assert.equal(
      css.includes(forbiddenStateDone),
      false,
      `${file} must not reference forbidden ${forbiddenStateDone}-* tokens`,
    )
    if (file !== '00-tokens.css') {
      assert.equal(css.includes('--dsw-'), false, `${file} must not reference --dsw-* tokens`)
    }
  }
})

test('00-tokens.css preserves core Apple Light and Quartz Dark tokens for root and portals', () => {
  const tokens = readCss('00-tokens.css')

  // Root & portal selectors for both light and dark themes
  assert.match(tokens, /\.dsh-fleet-root,\[data-fl-portal\]/)
  assert.match(tokens, /\[data-theme=dark\]/)
  assert.match(tokens, /\.dark/)
  assert.match(tokens, /\[data-theme=light\]/)

  // Apple Light opaque surfaces & core --fl-* / --fleet-* / --dsw-* tokens
  for (const snippet of [
    '--fl-bg-canvas:#f3f4f6',
    '--fl-bg-panel:#fff',
    '--fl-bg-sheet:#f8f9fb',
    '--fl-bg-popover:#fff',
    '--fl-text-1:',
    '--fl-text-2:',
    '--fl-accent:var(--fleet-accent,#3964fe)',
    '--fleet-bg:var(--dsw-alias-bg-base,#fff)',
    '--fleet-text:var(--dsw-alias-label-primary,#1d1d1f)',
    '--fleet-border:var(--dsw-alias-border-l2,',
    '--fleet-accent:',
    '--fleet-card:',
    '--fleet-menu-bg:',
  ]) {
    assert.ok(tokens.includes(snippet), `missing light token snippet: ${snippet}`)
  }

  // Quartz Dark opaque surfaces & core --fl-* / --fleet-* / --dsw-* dark overrides
  for (const snippet of [
    '--fl-bg-canvas:#0b0c0f',
    '--fl-bg-panel:#1a1b20',
    '--fl-bg-sheet:#222329',
    '--fl-bg-popover:#2a2b32',
    '--fl-accent:#0a84ff',
    '--dsw-alias-bg-base:#121318',
    '--dsw-alias-label-primary:rgba(255,255,255,.92)',
    '--fleet-bg:#0b0c0f',
    '--fleet-card:#1a1b20',
    '--fleet-menu-bg:#222329',
    '--fleet-accent:#0a84ff',
  ]) {
    assert.ok(tokens.includes(snippet), `missing dark token snippet: ${snippet}`)
  }

  // No opaque-surface regressions or unbalanced braces/parens
  assert.doesNotMatch(tokens, /--fl-bg-(panel|sheet|popover):rgba\(/)
  let braces = 0
  let parens = 0
  let quote = null
  for (let i = 0; i < tokens.length; i++) {
    const ch = tokens[i]
    if (quote) {
      if (ch === '\\') { i++; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '{') braces++
    else if (ch === '}') { braces--; assert.ok(braces >= 0, 'negative brace depth') }
    else if (ch === '(') parens++
    else if (ch === ')') { parens--; assert.ok(parens >= 0, 'negative paren depth') }
  }
  assert.equal(braces, 0, 'unbalanced curly braces in 00-tokens.css')
  assert.equal(parens, 0, 'unbalanced parentheses in 00-tokens.css')
})
