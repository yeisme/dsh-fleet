import { domainMethods } from './_factory.js'

/** Handoff domain facade. The adapter owns transport and route details. */
export function createHandoffDomain(adapter) {
  const methods = domainMethods(adapter, ['getHandoffs', 'createHandoff', 'acceptHandoff'])
  const route = async (path, init = {}) => {
    if (typeof adapter?._json !== 'function' || !adapter?.baseUrl) return { ok: false, status: 501, reason: 'unsupported', message: path }
    return adapter._json(`${adapter.baseUrl}/handoff${path}`, init)
  }
  return {
    ...methods,
    list: (options = {}) => typeof adapter?.getHandoffs === 'function' ? adapter.getHandoffs(options) : route(''),
    send: (packet) => typeof adapter?.createHandoff === 'function' ? adapter.createHandoff(packet) : route('', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(packet) }),
  }
}

export const HANDOFF_SECTIONS = Object.freeze([
  'taskBrief', 'recentSteps', 'changedFiles', 'gitDiffStat', 'openQuestions', 'attachments',
])

export function validateHandoffPacket(packet) {
  const errors = []
  if (!packet || typeof packet !== 'object') return { valid: false, errors: ['packet'] }
  for (const key of ['from', 'to', 'sections', 'text', 'redaction']) {
    if (!(key in packet)) errors.push(key)
  }
  if (packet.expectRevision !== undefined && (!Number.isInteger(packet.expectRevision) || packet.expectRevision < 0)) {
    errors.push('expectRevision')
  }
  if (packet.sections && typeof packet.sections === 'object') {
    for (const section of HANDOFF_SECTIONS) {
      if (!(section in packet.sections)) errors.push(`sections.${section}`)
    }
    if (packet.sections.attachments !== undefined && !Array.isArray(packet.sections.attachments)) errors.push('sections.attachments')
  }
  return { valid: errors.length === 0, errors }
}
