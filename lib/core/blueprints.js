import crypto from 'node:crypto'
function object(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) }
export class BlueprintStore {
  #items = new Map()
  constructor({ file } = {}) { this.file = file }
  list() { return [...this.#items.values()].map(item => structuredClone(item)) }
  get(id) { return this.#items.get(id) ? structuredClone(this.#items.get(id)) : null }
  put(input) { if (!object(input) || typeof input.name !== 'string' || !Array.isArray(input.members ?? input.steps)) throw new TypeError('blueprint is invalid'); const item = { id: input.id ?? crypto.randomUUID(), name: input.name.slice(0, 240), description: typeof input.description === 'string' ? input.description.slice(0, 4000) : '', version: Number.isInteger(input.version) ? input.version : 1, params: Array.isArray(input.params) ? input.params.slice(0, 32) : [], members: (input.members ?? input.steps).slice(0, 12), links: Array.isArray(input.links) ? input.links : [], source: input.source ?? 'user' }; this.#items.set(item.id, item); return structuredClone(item) }
  delete(id) { return this.#items.delete(id) }
  export(id) { const item = this.get(id); return item ? JSON.stringify(item) : null }
  import(text) { return this.put(JSON.parse(text)) }
  async apply(id, params, { dryRun = false, confirm = false, create } = {}) { const item = this.get(id); if (!item) throw new Error('blueprint not found'); const plan = { id, members: item.members.map(member => ({ ...member, params })), count: item.members.length }; if (dryRun || confirm !== true) return { ok: true, dryRun: true, plan }; const results = []; for (const member of item.members) { try { results.push({ key: member.key, ok: true, pane: await create?.(member, params) }) } catch (error) { results.push({ key: member.key, ok: false, reason: error?.code ?? 'failed' }) } } return { ok: results.every(result => result.ok), results } }
}
