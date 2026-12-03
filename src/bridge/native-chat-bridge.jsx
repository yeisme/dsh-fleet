/**
 * V25 Native Chat Bridge entry.
 *
 * Replaces the legacy dock and auxiliary terminal view with the minimal
 * zero-chrome `AcpInlineAlert` (returns `null` for healthy live ACP sessions
 * and DSH native sessions; renders a slim inline bar only for disconnected,
 * needs-auth, readonly, or fallback userQuestions states).
 */
export {
  AcpInlineAlert,
  AcpInlineAlert as FleetBridgeInputDock,
  BRIDGE_HYDRATION_TIMEOUT_MS,
  extractDockAcpV2,
  extractRuntimeOptions,
  formatBridgeBranchBadge,
  formatBridgeRuntimeLabel,
  normalizeElicitationFields,
  resolveBridgeGlyphKind,
} from './acp-inline-alert.jsx'
