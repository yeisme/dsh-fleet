import crypto from 'node:crypto'
import { request as httpsRequest } from 'node:https'
export const PRIVACY_KEYS = Object.freeze(['event', 'project', 'agent', 'kind', 'status', 'title'])
function privacyPayload(event = {}) { return Object.fromEntries(PRIVACY_KEYS.filter(key => event[key] !== undefined).map(key => [key, typeof event[key] === 'string' ? event[key].slice(0, 240) : event[key]])) }
export { privacyPayload }
export function signPayload(body, secret) { return crypto.createHmac('sha256', secret).update(body).digest('hex') }
export class Notifier {
  #rules = []; #channels = []; #log = []; #presence = new Map()
  rules() { return structuredClone(this.#rules) }
  channels() { return this.#channels.map(channel => ({ ...channel, secret: undefined })) }
  setRules(value) { this.#rules = Array.isArray(value) ? structuredClone(value) : []; return this.rules() }
  setChannels(value) { this.#channels = Array.isArray(value) ? structuredClone(value) : []; return this.channels() }
  presence({ clientId, visible }) { if (typeof clientId !== 'string' || !clientId) throw new TypeError('clientId required'); this.#presence.set(clientId, { visible: visible === true, at: Date.now() }); return { ok: true, away: this.isAway() } }
  isAway(now = Date.now()) { return ![...this.#presence.values()].some(item => item.visible && now - item.at < 45000) }
  log() { return this.#log.slice(-50).map(item => ({ ...item })) }
  async test({ channel, event = { event: 'test', title: 'Fleet test notification' } } = {}) { const started = Date.now(); const payload = privacyPayload(event); const body = JSON.stringify(payload); const target = this.#channels.find(item => item.id === channel || item.kind === channel); if (!target) throw new Error('channel not found'); let result = 'ok'; try { if (target.kind === 'webhook' || target.kind === 'feishu') { const url = new URL(target.url); if (!['https:', 'http:'].includes(url.protocol) || url.protocol === 'http:' && !url.hostname.endsWith('.localhost')) throw new Error('notification URL must use https'); await new Promise((resolve, reject) => { const req = httpsRequest(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(target.secret ? { 'X-Fleet-Signature': signPayload(body, target.secret) } : {}) } }, response => { response.resume(); response.on('end', resolve) }); req.on('error', reject); req.end(body) }) } } catch (error) { result = error?.code ?? 'failed' } const entry = { at: Date.now(), rule: 'test', channel: target.id ?? target.kind, result, ms: Date.now() - started }; this.#log.push(entry); return { ok: result === 'ok', result, ms: entry.ms, payload } }
}
