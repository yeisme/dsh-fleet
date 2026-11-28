import { canPreflight } from './delivery-loop.js'
export function PreflightCard({ capabilities, result }) { if (!canPreflight(capabilities)) return <div className="wb-delivery-preflight">预检不可用</div>; return <div className="wb-delivery-preflight"><strong>合并树预检</strong><span>{result?.clean ? '无冲突' : `发现 ${result?.conflicts?.length || 0} 个冲突`}</span></div> }
