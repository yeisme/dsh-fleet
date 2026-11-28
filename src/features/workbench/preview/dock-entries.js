import { registerDockEntry } from '../../../ui/context-dock/index.js'
import { FilePreviewWorkbench } from '../../../fleet/file-preview-pane.jsx'
import { Inspector } from '../../../fleet/inspector.jsx'
export function registerPreviewDockEntries() {
  return [registerDockEntry('preview', FilePreviewWorkbench), registerDockEntry('assets', FilePreviewWorkbench), registerDockEntry('inspector', Inspector)]
}
