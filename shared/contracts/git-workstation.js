/** GitKraken-style local workstation actions. Kept separate from DELIVERY_ACTIONS. */
export const GIT_WORKSTATION_ACTIONS = Object.freeze([
  'stage-hunk',
  'unstage-hunk',
  'commit',
  'checkout',
  'create-branch',
  'stash-push',
  'stash-pop',
  'stash-drop',
])

export const GIT_WORKSTATION_ACTION_SET = new Set(GIT_WORKSTATION_ACTIONS)
export const GIT_BRANCH_RE = /^(?!-)(?!.*(?:\.\.|@\{|\/\/|\/$|\.$|\.lock$))[a-zA-Z0-9_][a-zA-Z0-9._/-]{0,199}$/
export const GIT_COMMIT_RE = /^[0-9a-fA-F]{7,40}$/

export function isGitWorkstationAction(value) {
  return typeof value === 'string' && GIT_WORKSTATION_ACTION_SET.has(value)
}
