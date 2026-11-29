import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseByteRange } from '../lib/fleet/file-raw-range.js'
import { parseXlsxBuffer } from '../lib/fleet/xlsx-parser.js'

describe('V11 preview range and spreadsheet contracts', () => {
  it('parses open, closed, suffix and invalid ranges', () => {
    assert.deepEqual(parseByteRange('bytes=0-3', 10), { ok: true, partial: true, start: 0, end: 3, length: 4, contentRange: 'bytes 0-3/10' })
    assert.deepEqual(parseByteRange('bytes=4-', 10), { ok: true, partial: true, start: 4, end: 9, length: 6, contentRange: 'bytes 4-9/10' })
    assert.deepEqual(parseByteRange('bytes=-3', 10), { ok: true, partial: true, start: 7, end: 9, length: 3, contentRange: 'bytes 7-9/10' })
    assert.equal(parseByteRange('bytes=10-11', 10).status, 416)
  })

  it('rejects xlsx buffers over the bounded parser size', () => {
    assert.throws(() => parseXlsxBuffer(Buffer.alloc(8 * 1024 * 1024 + 1)), /8 MiB/)
  })
})
