import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const schemaPath = path.join(root, 'shared/contracts/fleet.schema.json')
const outputPath = path.join(root, 'shared/contracts/constants.js')
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))
const keys = schema.$defs.Key.enum
const verbs = schema.$defs.ActResponse.properties.verb.enum
const source = [
  "import contract from './fleet.schema.json' with { type: 'json' }",
  '',
  'export const WHITELIST_KEYS = Object.freeze(' + JSON.stringify(keys) + ')',
  'export const KEYS = WHITELIST_KEYS',
  'export const VERBS = Object.freeze(' + JSON.stringify(verbs) + ')',
  'export const SPAWN_KINDS = Object.freeze(["claude", "codex", "pi", "opencode", "gemini", "grok", "agy"])',
  "export const AGENT_NAME_RE = new RegExp(contract.$defs.AgentName.pattern, 'u')",
  'export const KEY_ENUM = WHITELIST_KEYS',
  'export const DELIVERY_ACTIONS = Object.freeze(["stage", "unstage", "discard", "stage-all", "unstage-all", "commit", "stash-push", "stash-apply", "stash-drop", "push", "pr-draft", "worktree-cleanup"])',
  'export const LINK_KINDS = Object.freeze(["swarm", "handoff", "conflict", "worktree", "bridge"])',
  '',
].join('\n')
if (process.argv.includes('--check')) {
  const current = fs.readFileSync(outputPath, 'utf8')
  if (current !== source) {
    process.stderr.write('shared/contracts/constants.js is stale. Run node scripts/gen-contracts.mjs.\\n')
    process.exitCode = 1
  }
} else fs.writeFileSync(outputPath, source)
