/**
 * DSH Composer extensions (V19 upgrade):
 *  - Re-exports `FleetStatusTray` and `FleetTrayAlert` from `./status-tray.jsx`.
 *  - Preserves 100% prop backward compatibility for `FleetComposerChip` (`conversation.input.left`)
 *    and `FleetComposerAlert` (`conversation.input.right`) consumed by `src/main.js`.
 */
import { FleetStatusTray, FleetTrayAlert } from './status-tray.jsx'

export { FleetStatusTray, FleetTrayAlert }

export function FleetComposerChip(props) {
  return <FleetStatusTray {...props} />
}

export function FleetComposerAlert(props) {
  return <FleetTrayAlert {...props} />
}
