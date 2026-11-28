import { useEffect } from 'react'
import { FleetView } from './fleet-view-impl.jsx'
import { destroyPortalRoot, getPortalRoot } from '../ui/primitives/portal-root.jsx'
export function FleetShell(props) {
  useEffect(() => { getPortalRoot(); return () => destroyPortalRoot() }, [])
  return <FleetView {...props} />
}
