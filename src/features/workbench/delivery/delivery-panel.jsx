import { ParityBadges } from '../../../ui/primitives/parity-badges.jsx'
import { DELIVERY_LABELS, DELIVERY_STAGES, buildPushSummary } from './delivery-loop.js'
import { PreflightCard } from './preflight-card.jsx'
export function DeliveryPanel({ capabilities = {}, current = 'changes', remote, branch, ahead = null, preflight, children }) { return <section className="wb-delivery-panel"><ParityBadges capabilities={capabilities} /><ol>{DELIVERY_STAGES.map((stage) => <li key={stage} data-stage={stage} data-current={stage === current}>{DELIVERY_LABELS[stage]}</li>)}</ol>{remote || branch ? <p>{buildPushSummary({ remote, branch, ahead }).remote} · {branch} · ahead {ahead ?? '未知'}</p> : null}<PreflightCard capabilities={capabilities} result={preflight} />{children}</section> }
