import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
test('source UI text contains no emoji', () => {
  const root = new URL('../src/', import.meta.url)
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)])
  const files = walk(root.pathname).filter((file) => /\.(jsx?|tsx?)$/.test(file))
  const emoji = /[\u{1F000}-\u{1FAFF}]/u
  for (const file of files) if (file.endsWith('screen-digest.js')) continue
  else if (emoji.test(fs.readFileSync(file, 'utf8'))) assert.fail(file)
})
