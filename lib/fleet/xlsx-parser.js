import { inflateRawSync } from "node:zlib"

export const MAX_FILE_BYTES = 8 * 1024 * 1024
export const MAX_SHEETS = 16
export const MAX_ROWS = 500
export const MAX_COLS = 64

const xmlUnescape = (value) => String(value || "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", "\"").replaceAll("&apos;", "'").replaceAll("&amp;", "&")
function attrs(text) {
  const out = {}
  const re = /([:\w-]+)\s*=\s*["\']([^"\']*)["\']/g
  for (const match of String(text).matchAll(re)) out[match[1]] = xmlUnescape(match[2])
  return out
}
function innerText(xml, tag) {
  const match = String(xml).match(new RegExp("<" + tag + "[^>]*>([\s\S]*?)</" + tag + ">"))
  return match ? xmlUnescape(match[1].replace(/<[^>]+>/g, "")) : ""
}
function entries(buffer) {
  const eocd = Buffer.from(buffer).lastIndexOf(Buffer.from([80, 75, 5, 6]))
  if (eocd < 0) throw new Error("invalid xlsx zip")
  const count = buffer.readUInt16LE(eocd + 10)
  const centralOffset = buffer.readUInt32LE(eocd + 16)
  const out = new Map()
  let cursor = centralOffset
  for (let i = 0; i < count && cursor + 46 <= buffer.length; i += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) break
    const method = buffer.readUInt16LE(cursor + 10)
    const size = buffer.readUInt32LE(cursor + 20)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8")
    cursor += 46 + nameLength + extraLength + commentLength
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) continue
    const start = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28)
    const packed = buffer.subarray(start, start + size)
    if (method === 0) out.set(name, packed)
    else if (method === 8) out.set(name, inflateRawSync(packed))
  }
  return out
}
function columnIndex(ref) {
  const letters = String(ref).match(/[A-Z]+/i)?.[0] || "A"
  let result = 0
  for (const char of letters.toUpperCase()) result = result * 26 + char.charCodeAt(0) - 64
  return result - 1
}
function cellValue(cell, shared) {
  const head = cell.slice(0, cell.indexOf(">") + 1)
  const cellAttrs = attrs(head)
  const value = innerText(cell, "v")
  if (cellAttrs.t === "s") return shared[Number(value)] ?? ""
  if (cellAttrs.t === "inlineStr") return innerText(cell, "t")
  if (cellAttrs.t === "b") return value === "1"
  if (cellAttrs.t === "str") return value
  if (value === "") return ""
  const number = Number(value)
  return Number.isFinite(number) ? number : value
}

export function parseXlsxBuffer(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input || [])
  if (buffer.length > MAX_FILE_BYTES) throw new Error("xlsx exceeds 8 MiB limit")
  const zip = entries(buffer)
  const workbook = zip.get("xl/workbook.xml")?.toString("utf8")
  if (!workbook) throw new Error("xlsx workbook missing")
  const rels = zip.get("xl/_rels/workbook.xml.rels")?.toString("utf8") || ""
  const relationMap = {}
  for (const match of rels.matchAll(/<Relationship[^>]*Id=["\']([^"\']+)["\'][^>]*Target=["\']([^"\']+)["\']/g)) relationMap[match[1]] = match[2]
  const sharedXml = zip.get("xl/sharedStrings.xml")?.toString("utf8") || ""
  const shared = [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((match) => innerText(match[1], "t"))
  const allSheets = [...workbook.matchAll(/<sheet\b/g)]
  const sheetNodes = [...workbook.matchAll(/<sheet\b([^>]+)>/g)].slice(0, MAX_SHEETS)
  let truncated = sheetNodes.length < allSheets.length
  const sheets = []
  for (const sheetNode of sheetNodes) {
    const sheetAttrs = attrs(sheetNode[1])
    let target = relationMap[sheetAttrs["r:id"]] || ""
    if (target.startsWith("/")) target = target.slice(1)
    if (!target.startsWith("xl/")) target = "xl/" + target
    const xml = zip.get(target)?.toString("utf8") || ""
    const rowNodes = [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)]
    if (rowNodes.length > MAX_ROWS) truncated = true
    const rows = []
    let totalCols = 0
    for (const rowNode of rowNodes.slice(0, MAX_ROWS)) {
      const row = []
      for (const cellNode of rowNode[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const index = columnIndex(attrs(cellNode[1]).r || "A")
        if (index >= MAX_COLS) { truncated = true; continue }
        while (row.length <= index) row.push("")
        row[index] = cellValue("<c " + cellNode[1] + ">" + cellNode[2] + "</c>", shared)
        totalCols = Math.max(totalCols, index + 1)
      }
      rows.push(row)
    }
    sheets.push({ name: sheetAttrs.name || "Sheet" + (sheets.length + 1), rows, totalRows: rowNodes.length, totalCols, truncated })
  }
  return { sheets, truncated }
}
