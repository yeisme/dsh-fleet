/** Toolchain fixture is intentionally metadata-only. */
export const CicdFixture = Object.freeze({ ok: true, domain: 'cicd', tools: [{ id: 'herdr', name: 'herdr', status: 'ok', version: '0.9.5' }, { id: 'git', name: 'git', status: 'ok', version: '2.44' }, { id: 'gh', name: 'gh', status: 'warn', version: null }, { id: 'ssh', name: 'ssh', status: 'ok', version: 'OpenSSH' }, { id: 'node', name: 'node', status: 'ok', version: '24.9' }] })
export default CicdFixture
