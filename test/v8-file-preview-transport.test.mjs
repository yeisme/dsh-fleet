import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { FixtureTransport } from '../src/fleet/transport.js'

describe('V8 FixtureTransport file preview APIs', () => {
  it('resolves, previews, streams raw SVG URL, and lists file tree deterministically', async () => {
    const transport = new FixtureTransport({ scenario: 'busy', delta: 0 })

    const r1 = await transport.resolveFile('w1:p1', 'stage.jsx:8')
    assert.equal(r1.ok, true)
    assert.equal(r1.resolved.relPath, 'src/fleet/stage.jsx')
    assert.equal(r1.resolved.line, 8)
    assert.equal(r1.resolved.kind, 'code')

    const p1 = await transport.getFilePreview('w1:p1', r1.resolved.path)
    assert.equal(p1.ok, true)
    assert.match(p1.content, /handleSmartOpen/)

    const svgRes = await transport.resolveFile('w1:p1', 'docs/architecture.svg')
    assert.equal(svgRes.ok, true)
    assert.equal(svgRes.resolved.kind, 'svg')
    const rawUrl = transport.getFileRawUrl('w1:p1', svgRes.resolved.path)
    assert.match(rawUrl, /^data:image\/svg\+xml/)

    const tree = await transport.getFileTree('w1:p1', { dir: '' })
    assert.equal(tree.ok, true)
    assert.ok(tree.entries.some((e) => e.name === 'docs' && e.isDir))
    assert.ok(tree.entries.some((e) => e.name === 'package.json' && !e.isDir))

    const docsTree = await transport.getFileTree('w1:p1', { dir: 'docs' })
    assert.equal(docsTree.ok, true)
    assert.ok(docsTree.entries.some((e) => e.name === 'mockup.html' && e.kind === 'html'))
  })
})
