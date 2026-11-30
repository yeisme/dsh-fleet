import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { buildMentionDrillRoot, detectMentionTrigger, getPromptHistory, groupMentionItems, rememberPrompt, splitMentionMatch, getSlashCommands } from '../src/fleet/composer-helpers.js'

const composerCss = fs.readFileSync(new URL('../src/ui/styles/12d-composer.css', import.meta.url), 'utf8')

test('mention trigger opens immediately at a boundary', () => {
  assert.deepEqual(detectMentionTrigger('@com', 4), { start: 0, end: 4, query: 'com' })
  assert.equal(detectMentionTrigger('mail@example', 12), null)
})

test('mention rows use the four stable sections', () => {
  const root = buildMentionDrillRoot({ files: [{ path: 'src/main.js' }], panes: [{ id: 'p2', agent: { kind: 'codex' } }] })
  const sections = groupMentionItems(root).map((group) => group.key)
  assert.deepEqual(sections, ['文件', 'Agent 面板', 'Git / 变更', '工作区'])
})

test('prompt history is per pane and capped at twenty', () => {
  let history = new Map()
  for (let i = 0; i < 24; i += 1) history = rememberPrompt(history, 'pane-a', `prompt-${i}`)
  history = rememberPrompt(history, 'pane-b', 'other')
  assert.equal(getPromptHistory(history, 'pane-a').length, 20)
  assert.equal(getPromptHistory(history, 'pane-a')[0], 'prompt-23')
  assert.deepEqual(getPromptHistory(history, 'pane-b'), ['other'])
})

test('mention match splitting is safe for rendering', () => {
  assert.deepEqual(splitMentionMatch('composer.jsx', 'pos'), [
    { text: 'com', match: false },
    { text: 'pos', match: true },
    { text: 'er.jsx', match: false },
  ])
})

test('slash registry includes Fleet controls and agent-specific commands', () => {
  const codex = getSlashCommands('codex')
  assert.ok(codex.fleet.some((item) => item.cmd === 'review'))
  assert.ok(codex.fleet.some((item) => item.cmd === 'handoff'))
  assert.ok(codex.native.some((item) => item.cmd === 'model'))
})

test('composer polish keeps overlays full width and textarea borderless', () => {
  assert.match(composerCss, /left:0;right:0;width:100%;max-width:none/)
  assert.match(composerCss, /dsh-fleet-composer-textarea:focus[^}]*outline:none!important/)
  assert.ok(Buffer.byteLength(composerCss) <= 4100, `12d-composer.css exceeds 4,100 B (${Buffer.byteLength(composerCss)} B)`)
  const tokensCss = fs.readFileSync(new URL('../src/ui/styles/00-tokens.css', import.meta.url), 'utf8')
  const primCss = fs.readFileSync(new URL('../src/ui/styles/03-primitives.css', import.meta.url), 'utf8')
  assert.doesNotMatch(tokensCss, /\.dsh-fleet-(?:mention-menu|slash-menu|menu-surface|popup-card)\{[^}]*max-width:4[24]0px/)
  assert.match(primCss, /:focus-visible:not\(textarea\)/)
})

test('ensureStyles updates existing style tags in place across HMR reloads', () => {
  const stylesDir = new URL('../src/ui/styles/', import.meta.url)
  const src = fs.readFileSync(new URL('./index.js', stylesDir), 'utf8')
    .replace(/^import\s+(\w+)\s+from\s+'(\.\/[^']+)'\s+with\s+\{\s*type:\s*'text'\s*\}\s*$/gm, (_, name, rel) => {
      const css = fs.readFileSync(new URL(rel, stylesDir), 'utf8')
      return `const ${name} = ${JSON.stringify(css)}`
    })
    .replace(/\bexport\s+(?=const|function)/g, '')
  const { ensureStyles, FLEET_STYLE_ID } = new Function(`${src}\nreturn { ensureStyles, FLEET_STYLE_ID }`)()
  const nodes = []
  const makeStyle = (id, text) => {
    const el = {
      id,
      textContent: text,
      parentNode: head,
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v },
      remove() { const i = nodes.indexOf(el); if (i >= 0) nodes.splice(i, 1) },
    }
    return el
  }
  const head = {
    appendChild(el) {
      const i = nodes.indexOf(el)
      if (i >= 0) nodes.splice(i, 1)
      el.parentNode = head
      nodes.push(el)
    },
  }
  const stale = makeStyle(FLEET_STYLE_ID + '-workbench', '/* stale */')
  const dup = makeStyle(FLEET_STYLE_ID + '-workbench', '/* dup */')
  nodes.push(stale, dup)
  const doc = {
    head,
    createElement: () => makeStyle('', ''),
    getElementById: (id) => nodes.find((n) => n.id === id) ?? null,
    querySelectorAll: (sel) => {
      const id = sel.replace(/^style#/, '')
      return nodes.filter((n) => n.id === id)
    },
  }
  ensureStyles('all', doc)
  const wbNodes = nodes.filter((n) => n.id === FLEET_STYLE_ID + '-workbench')
  assert.equal(wbNodes.length, 1)
  assert.match(wbNodes[0].textContent, /max-width:none/)
  const baseIdx = nodes.findIndex((n) => n.id === FLEET_STYLE_ID)
  const wbIdx = nodes.findIndex((n) => n.id === FLEET_STYLE_ID + '-workbench')
  assert.ok(baseIdx >= 0 && wbIdx > baseIdx, 'workbench styles must follow base styles')
})
