import test from 'node:test'
import assert from 'node:assert/strict'
import { HANDOFF_SECTIONS, validateHandoffPacket } from '../src/sdk/domains/handoff.js'
import { createHandoffPacket, handoffGuard, redactHandoffText, validatePacketForSend } from '../src/features/workbench/handoff/model.js'
import { readFileSync } from 'node:fs'

const complete = () => createHandoffPacket({ from: { paneId: 'a' }, to: { paneId: 'b' }, sections: Object.fromEntries(HANDOFF_SECTIONS.map((key) => [key, key === 'attachments' ? [] : 'ok'])), text: '继续处理', expectRevision: 4 })
test('HandoffPacket contains every contract section', () => { const packet = complete(); assert.equal(validateHandoffPacket(packet).valid, true); assert.deepEqual(Object.keys(packet.sections), HANDOFF_SECTIONS) })
test('missing packet fields are reported', () => assert.equal(validateHandoffPacket({}).valid, false))
test('attachments must be an array', () => { const packet = complete(); packet.sections.attachments = 'bad'; assert.equal(validateHandoffPacket(packet).errors.includes('sections.attachments'), true) })
test('redaction returns a hit count', () => { const result = redactHandoffText('token=abc1234567890123'); assert.equal(result.hits, 1); assert.match(result.text, /已脱敏/) })
test('personal paths are redacted', () => assert.equal(redactHandoffText(['/','Users','/alice/project'].join('')).text, '/workspace/user/project'))
test('private addresses are redacted', () => assert.equal(redactHandoffText('192.168.1.5').text, 'example.invalid'))
test('packet text uses redacted content', () => assert.equal(complete().text, '继续处理'))
test('working target requires explicit opt in', () => assert.deepEqual(handoffGuard({ target: { writable: true, status: 'working' }, expectRevision: 1 }), { allowed: false, reason: 'target-working', requiresOptIn: true }))
test('working target can be opted in', () => assert.equal(handoffGuard({ target: { writable: true, status: 'working' }, expectRevision: 1, forceWorking: true }).allowed, true))
test('read-only target is rejected', () => assert.equal(handoffGuard({ target: { writable: false }, expectRevision: 1 }).reason, 'target-read-only'))
test('expectRevision is mandatory', () => assert.equal(handoffGuard({ target: { writable: true } }).reason, 'expectRevision-required'))
test('valid packet is sendable with matching guard', () => assert.equal(validatePacketForSend(complete(), { writable: true, status: 'idle' }).valid, true))
test('invalid packet cannot be sent', () => assert.equal(validatePacketForSend({ ...complete(), expectRevision: -1 }, { writable: true }).valid, false))
test('schema packet keeps redaction metadata', () => { const packet = complete(); assert.equal(typeof packet.redaction.hits, 'number'); assert.equal(typeof packet.redaction.rules, 'number') })
test('handoff UI and SDK do not use bare fetch or route literals', () => { const source = readFileSync(new URL('../src/features/workbench/handoff/handoff-sheet.jsx', import.meta.url), 'utf8') + readFileSync(new URL('../src/features/workbench/handoff/model.js', import.meta.url), 'utf8'); assert.equal(/\bfetch\s*\(/.test(source), false); assert.equal(source.includes('/plugin/fleet/'), false) })
test('spawn target can be validated through writable target metadata', () => assert.equal(handoffGuard({ target: { spawn: { kind: 'agy' }, writable: true }, expectRevision: 0 }).allowed, true))
test('redaction is deterministic', () => assert.deepEqual(redactHandoffText('token=abc1234567890123'), redactHandoffText('token=abc1234567890123')))
