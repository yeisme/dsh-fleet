import fs from 'node:fs'
import zlib from 'node:zlib'

const file = process.argv[2] || 'client.js'
const bytes = fs.readFileSync(file)
const gzip6 = zlib.gzipSync(bytes, { level: 6 })
const text = bytes.toString('utf8')
const markers = [['bundle-prefix', 0], ['legacy', text.indexOf('/* glue (scripts/build.mjs)')], ['styles', text.indexOf('/* Top bar & banners */')]]
const breakdown = markers.map(([name, start], index) => ({ name, bytes: Math.max(0, (index + 1 < markers.length ? markers[index + 1][1] : bytes.length) - start) }))
console.log(JSON.stringify({ file, rawBytes: bytes.length, gzip6Bytes: gzip6.length, breakdown }, null, 2))
