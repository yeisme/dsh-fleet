import { ComposerView } from '../features/workbench/composer/composer-view.jsx'
export { composerMode } from '../features/workbench/composer/mode.js'
export { parseMention, mentionCandidates, resolveMention } from '../features/workbench/composer/mentions.js'
export { parseCommand, interceptCommand, sendWithRevision } from '../features/workbench/composer/commands.js'
export { buildExpandedPrompt, detectMentionTrigger, detectSlashTrigger } from './composer-helpers.js'

/** Compatibility entry point retained for Stage callers. */
export function SmartComposer({ pane, onSend, onFleetCommand, onAction, attachActive = false, policy = 'all', contextPercent = null, cost = null }) {
  return <ComposerView pane={pane} policy={policy} attachActive={attachActive} onSend={async (payload) => onSend?.(payload.text ?? payload)} onCommand={onFleetCommand} onAction={onAction} contextPercent={contextPercent} cost={cost} />
}

export default SmartComposer
