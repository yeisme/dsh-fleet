import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  computeAutoFitMetrics,
  formatDurationCompact,
  formatTokensCompact,
  measureDisplayCols,
} from '../src/fleet/pane-helpers.js'

describe('Adaptive TUI Auto-Fit & CJK column measurement', () => {
  it('measures ASCII, ANSI-colored, box-drawing, and double-width CJK display columns accurately', () => {
    assert.equal(measureDisplayCols('hello world'), 11)
    assert.equal(measureDisplayCols('\u001b[1;36mhello\u001b[0m'), 5)
    assert.equal(measureDisplayCols('中文测试'), 8)
    assert.equal(measureDisplayCols('│ 状态: 运行中 │'), 16)
    assert.equal(measureDisplayCols('short\n这是一个较长的行ABC'), 19)
  })

  it('scales font smoothly between minFont and maxFont without horizontal clipping', () => {
    const narrow = computeAutoFitMetrics({ containerWidth: 420, containerHeight: 500, cols: 100, rows: 32 })
    assert.equal(narrow.fontSize, 9.5)
    assert.equal(narrow.clipped, true)
    assert.equal(narrow.cols, 100)
    assert.equal(narrow.rows, 32)

    const medium = computeAutoFitMetrics({ containerWidth: 760, containerHeight: 620, cols: 118, rows: 38 })
    assert.ok(medium.fontSize >= 9.5 && medium.fontSize <= 14.5)
    assert.equal(medium.clipped, false)
    assert.ok(medium.fontSize * 0.6 * 118 <= 760)

    const wide = computeAutoFitMetrics({ containerWidth: 1440, containerHeight: 900, cols: 118, rows: 38 })
    assert.equal(wide.fontSize, 14.5)
    assert.equal(wide.clipped, false)
    assert.ok(wide.scale > 1.15)
  })
})

describe('Compact token & duration formatters', () => {
  it('formats tokens cleanly (`1.4M`, `250K`, `820`, `0`)', () => {
    assert.equal(formatTokensCompact(0), '0')
    assert.equal(formatTokensCompact(-5), '0')
    assert.equal(formatTokensCompact(820), '820')
    assert.equal(formatTokensCompact(1500), '1.5K')
    assert.equal(formatTokensCompact(54_000), '54K')
    assert.equal(formatTokensCompact(250_000), '250K')
    assert.equal(formatTokensCompact(1_400_000), '1.4M')
    assert.equal(formatTokensCompact(2_000_000), '2M')
  })

  it('formats durations cleanly across ms, seconds, minutes, and hours', () => {
    assert.equal(formatDurationCompact(0), '0ms')
    assert.equal(formatDurationCompact(420), '420ms')
    assert.equal(formatDurationCompact(1500), '1.5s')
    assert.equal(formatDurationCompact(12_400), '12s')
    assert.equal(formatDurationCompact(135_000), '2m 15s')
    assert.equal(formatDurationCompact(120_000), '2m')
    assert.equal(formatDurationCompact(3_900_000), '1h 5m')
  })
})
