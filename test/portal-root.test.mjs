import test from 'node:test'
import assert from 'node:assert/strict'
import { destroyPortalRoot, getPortalRoot, syncPortalTheme } from '../src/ui/primitives/portal-root.js'
function installDom() {
  const attrs = new Map(); const classes = new Set(); const children = []
  const make = () => { const node = { dataset: {}, className: '', style: {}, isConnected: true }; node.classList = { contains: (x) => classes.has(x), toggle: (x, on) => on ? classes.add(x) : classes.delete(x) }; node.setAttribute = (k, v) => attrs.set(k, v); node.getAttribute = (k) => attrs.get(k) || null; node.removeAttribute = (k) => attrs.delete(k); node.appendChild = (x) => children.push(x); node.remove = () => { node.isConnected = false }; return node }
  const root = make(); globalThis.document = { body: { appendChild: (x) => children.push(x) }, documentElement: root, createElement: make, querySelector: () => null }; globalThis.MutationObserver = class { observe() {} disconnect() {} }; return { attrs, classes, children }
}
test('portal root is lazy, singleton, and zero-layout fixed overlay', () => {
  const dom = installDom()
  const first = getPortalRoot()
  assert.equal(first, getPortalRoot())
  assert.equal(dom.children.length, 1)
  assert.equal(first.style.position, 'fixed')
  assert.equal(first.style.height, '0')
  assert.equal(first.style.pointerEvents, 'none')
  destroyPortalRoot()
})
test('portal theme sync copies theme and dark class', () => { const dom = installDom(); const root = getPortalRoot(); dom.attrs.set('data-theme', 'dark'); dom.classes.add('dark'); syncPortalTheme(); assert.equal(root.getAttribute('data-theme'), 'dark'); assert.equal(root.classList.contains('dark'), true); destroyPortalRoot(); delete globalThis.document })
