/** RFC 7233 single-byte range parser used by Fleet raw media streaming. */
export function parseByteRange(value, size) {
  const total = Number(size)
  if (!Number.isSafeInteger(total) || total < 0) return { ok: false, status: 416, contentRange: 'bytes */0' }
  if (value == null || String(value).trim() === '') return { ok: true, partial: false, start: 0, end: Math.max(0, total - 1), length: total }
  const match = String(value).trim().match(/^bytes=(\d*)-(\d*)$/)
  if (!match || total === 0) return { ok: false, status: 416, contentRange: 'bytes */' + total }
  let start
  let end
  if (match[1] === '') {
    const suffix = Number(match[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { ok: false, status: 416, contentRange: 'bytes */' + total }
    start = Math.max(0, total - suffix)
    end = total - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? total - 1 : Number(match[2])
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= total || start > end) return { ok: false, status: 416, contentRange: 'bytes */' + total }
    end = Math.min(end, total - 1)
  }
  return { ok: true, partial: true, start, end, length: end - start + 1, contentRange: 'bytes ' + start + '-' + end + '/' + total }
}
export default parseByteRange
