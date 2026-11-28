export const DELIVERY_STAGES = Object.freeze(['changes', 'stashed', 'staged', 'committed', 'preflight', 'pushed', 'draft-pr', 'ci', 'cleanup'])
export const DELIVERY_LABELS = Object.freeze({ changes: '变更', stashed: '已存储', staged: '已暂存', committed: '已提交', preflight: '合并树预检', pushed: '已推送', 'draft-pr': '草稿 PR', ci: 'CI', cleanup: '安全清理' })
export function requireConfirm(payload = {}) { return payload?.confirm === true }
export function sanitizeRemote(remote) { return String(remote || '').replace(/((?:https?:\/\/|ssh:\/\/))[^@/]+@/g, '$1***@').replace(/[?#].*$/, '') }
export function stashKey(entry) { return String(entry?.sha || '') }
export function canPreflight(capabilities = {}) { return capabilities?.git?.mergeTree === true || capabilities?.gitMergeTree === true }
export function canDraftPr(capabilities = {}) { return capabilities?.pr?.gh === true || capabilities?.prGh === true }
export function cleanupChecks(checks = {}) { return { linkedWorktree: checks.linkedWorktree === true, cleanTree: checks.cleanTree === true, noLivePanes: checks.noLivePanes === true, mergedOrPushed: checks.mergedOrPushed === true } }
export function canCleanup(checks) { return Object.values(cleanupChecks(checks)).every(Boolean) }
export function buildPushSummary({ remote, branch, ahead } = {}) { return { remote: sanitizeRemote(remote), branch: String(branch || ''), ahead: Number.isFinite(ahead) ? ahead : null } }
