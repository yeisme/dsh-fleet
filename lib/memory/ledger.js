import { readFileSync } from 'node:fs'
export function loadPricing(file) { try { const value = JSON.parse(readFileSync(file, 'utf8')); return value && typeof value === 'object' ? value : null } catch { return null } }
export function estimateCost(usage = {}, pricing = null) { if (!pricing) return null; const rate = pricing[usage.model] ?? pricing.default; if (!rate) return null; return (Number(usage.inputTokens ?? 0) * Number(rate.input ?? 0) + Number(usage.outputTokens ?? 0) * Number(rate.output ?? 0)) / 1000000 }
