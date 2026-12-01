import React, { useState } from 'react'
import {
  IconCheck,
  IconLayers,
  IconPlus,
  IconRefresh,
  IconSlidersHorizontal,
  IconTerminal,
  IconTile,
} from '../../../../ui/primitives/icons.jsx'
import { CAPABILITY_BITS, validateBlueprint } from '../../model.js'

const TOOL_NAMES = ['herdr', 'git', 'gh', 'ssh', 'node', 'herdr agent attach', 'claude', 'codex', 'pi', 'opencode']

export function ToolchainSection({ tools = [], capabilities = {}, blueprints = [], onProbe, onApply }) {
  const [importError, setImportError] = useState(null)
  function importBlueprint(event) { const file = event.target.files?.[0]; if (!file) return; const reader = new FileReader(); reader.onload = () => { try { const result = validateBlueprint(JSON.parse(String(reader.result))); setImportError(result.ok ? null : result.reason); if (result.ok) onApply?.({ blueprint: result.value, dryRun: true }) } catch { setImportError('invalid-json') } }; reader.readAsText(file) }
  const byId = new Map(tools.map((tool) => [tool.id || tool.name, tool]))
  return (
    <section className="connections-section" aria-labelledby="connections-toolchain-title">
      <header className="connections-section-head">
        <div className="connections-head-copy">
          <IconTile icon={IconSlidersHorizontal} tone="amber" size={32} />
          <div>
            <h2 id="connections-toolchain-title">工具链与编队蓝图</h2>
            <p className="connections-muted">检测结果缓存，蓝图导入经过结构校验且成员不超过 12 个。</p>
          </div>
        </div>
        <button type="button" className="connections-primary" onClick={() => onProbe?.({ confirm: true })}>
          <IconRefresh size={12} />
          <span>重新体检</span>
        </button>
      </header>
      <div className="connections-tool-grid">
        {TOOL_NAMES.map((name) => {
          const tool = byId.get(name)
          const st = tool?.status || (tool?.ok ? 'ok' : 'unknown')
          return (
            <div className="connections-tool" key={name}>
              <div className="connections-tool-head">
                <IconTile icon={IconTerminal} tone={st === 'ok' ? 'emerald' : 'slate'} size={20} />
                <strong>{name}</strong>
              </div>
              <span className={`connections-tool-status connections-tool-status--${st}`}>
                {st === 'ok' && <IconCheck size={10} />}
                <span>{st}</span>
              </span>
              <code>{tool?.version || '—'}</code>
            </div>
          )
        })}
      </div>
      <div className="connections-capabilities">
        <h3>运行时能力矩阵</h3>
        {CAPABILITY_BITS.map((bit) => (
          <div className="connections-capability" key={bit}>
            <code>{bit}</code>
            <span className={capabilities[bit] ? 'connections-cap--on' : 'connections-cap--off'}>{capabilities[bit] ? '可用' : '不可用'}</span>
            <small>{capabilities[bit] ? '已满足前置条件' : '缺少对应运行时或策略开关'}</small>
          </div>
        ))}
      </div>
      <div className="connections-blueprints">
        <div className="connections-card-title"><IconLayers size={13} /><span>编队蓝图库</span></div>
        {blueprints.length > 0 && (
          <div className="connections-group">
            {blueprints.map((blueprint) => (
              <article className="connections-row" key={blueprint.id}>
                <IconTile icon={IconLayers} tone="teal" size={20} />
                <strong>{blueprint.name}</strong>
                <span className="connections-chip">{blueprint.members?.length ?? blueprint.steps?.length ?? 0} 个成员</span>
                <button type="button" className="connections-link" onClick={() => onApply?.({ blueprint, dryRun: true })}>预演应用</button>
              </article>
            ))}
          </div>
        )}
        <label className="connections-link connections-upload-btn">
          <IconPlus size={12} />
          <span>导入 JSON 蓝图</span>
          <input type="file" accept="application/json" onChange={importBlueprint} hidden />
        </label>
        {importError && <p className="connections-error">蓝图校验失败：{importError}</p>}
      </div>
    </section>
  )
}
