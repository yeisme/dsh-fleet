export function bucketAt(ts, step = 30) { const size = Math.max(1, Number(step)) * 1000; return Math.floor(Number(ts) / size) * size }
export function aggregateBuckets(rows = []) { return rows.map(row => ({ ...row })) }
