/** Privacy-safe notification fixture with no credential or payload echo. */
export const NotifyFixture = Object.freeze({ ok: true, domain: 'notify', channels: [{ id: 'macos', kind: 'macos', enabled: true, hasSecret: false }], rules: [], log: [] })
export default NotifyFixture
