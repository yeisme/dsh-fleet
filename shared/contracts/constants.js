import contract from './fleet.schema.json' with { type: 'json' }

export const WHITELIST_KEYS = Object.freeze(["enter","esc","tab","shift+tab","up","down","left","right","space","backspace","ctrl+c","ctrl+d","y","n","1","2","3","4"])
export const KEYS = WHITELIST_KEYS
export const VERBS = Object.freeze(["prompt","answer","keys","interrupt","rename","restart","close"])
export const SPAWN_KINDS = Object.freeze(["claude", "codex", "pi", "opencode", "gemini", "grok", "agy"])
export const AGENT_NAME_RE = new RegExp(contract.$defs.AgentName.pattern, 'u')
export const KEY_ENUM = WHITELIST_KEYS
export const DELIVERY_ACTIONS = Object.freeze(["stage", "unstage", "discard", "stage-all", "unstage-all", "commit", "stash-push", "stash-apply", "stash-drop", "push", "pr-draft", "worktree-cleanup"])
export const LINK_KINDS = Object.freeze(["swarm", "handoff", "conflict", "worktree", "bridge"])
