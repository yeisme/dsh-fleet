/** Deterministic canned data for the sessions domain fixture adapter. */
export const SessionsFixture = Object.freeze({
  ok: true,
  domain: 'sessions',
  capabilities: { 'sessions.fts': true, 'sessions.resume': true },
  items: [
    { id: 'archive-1', paneId: 'w1:p9', agent: 'claude', title: '审查构建脚本', cwd: '/workspace/demo', status: 'done', startedAt: 1800000000000, endedAt: 1800000060000, summary: '检查构建脚本并记录变更', resume_argv: ['claude', '--resume', 'archive-1'], project: 'dsh-fleet', host: 'local' },
  ],
})
export default SessionsFixture
