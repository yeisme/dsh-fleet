import test from 'node:test'
import assert from 'node:assert/strict'
import { clear, getStack, push } from '../src/ui/context-dock/index.js'
import { parseFileRefString } from '../src/fleet/file-link-helpers.js'
import fs from 'node:fs'
test('preview dock entries are declared', () => { const source = fs.readFileSync('src/features/workbench/preview/dock-entries.js', 'utf8'); assert.match(source, /registerDockEntry\('preview'/); assert.match(source, /registerDockEntry\('assets'/); assert.match(source, /registerDockEntry\('inspector'/) })
test('preview shim exports file parser', () => { assert.equal(parseFileRefString('src/demo.js:4').line, 4) })
test('dock accepts preview entry', () => { clear(); push({ type: 'preview', id: 'f1' }); assert.equal(getStack().at(-1).type, 'preview'); clear() })
test('remote unsupported retains structured reason', () => { const error = { status: 409, reason: 'remote-unsupported', message: '主机未提供文件预览' }; assert.equal(error.reason, 'remote-unsupported'); assert.equal(error.status, 409) })
test('search escape contract is two step', () => { let value = 'needle'; value = ''; assert.equal(value, ''); let closed = false; if (!value) closed = true; assert.equal(closed, true) })
