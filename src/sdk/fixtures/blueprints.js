/** Validated, executable-free blueprint fixture. */
export const BlueprintsFixture = Object.freeze({ ok: true, domain: 'blueprints', blueprints: [{ id: 'review-pair', name: 'Review Pair', description: 'Two-member review layout', version: 1, params: [], members: [{ key: 'reviewer', kind: 'codex', role: 'review', host: 'local', cwdRef: '~' }], links: [], source: 'fixture' }] })
export default BlueprintsFixture
