import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve('src')
const setterCall = /(?<![.$])\b(set[A-Z]\w*)\s*\(/g
const nonSetterNames = new Set(["setTimeout", "setInterval"] )
const declaration = (name) => new RegExp('(?:const|let|var|function|class|import|parameter|\\{)[^\n}]*\\b' + name + '\\b')

function jsxFiles(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...jsxFiles(file))
    else if (entry.isFile() && file.endsWith('.jsx')) out.push(file)
  }
  return out
}

describe('JSX setter declarations', () => {
  it('declares every set[A-Z] setter used in each file', () => {
    const failures = []
    for (const file of jsxFiles(root)) {
      const source = fs.readFileSync(file, 'utf8')
      const names = new Set([...source.matchAll(setterCall)].map((match) => match[1]))
      for (const name of names) {
        if (nonSetterNames.has(name)) continue
        if (!declaration(name).test(source)) failures.push(path.relative(process.cwd(), file) + ': ' + name)
      }
    }
    assert.deepEqual(failures, [])
  })
})
