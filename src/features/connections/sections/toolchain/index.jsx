import React, { useState } from 'react'
import {
  IconCheck,
  IconInfoCircle,
  IconLayers,
  IconPlus,
  IconRefresh,
  IconSlidersHorizontal,
  IconSpinner,
  IconTerminal,
  IconTile,
} from '../../../../ui/primitives/icons.jsx'
import { CAPABILITY_BITS, blueprintErrorText, errorText, planBlueprint, validateBlueprint } from '../../model.js'
import { InlineError, SectionSkeleton } from '../../ui.jsx'

const TOOL_NAMES = ['herdr', 'git', 'gh', 'ssh', 'node', 'herdr agent attach', 'claude', 'codex', 'pi', 'opencode']

const TOOL_STATUS_LABELS = Object.freeze({ ok: '可用', missing: '未找到', unknown: '未检测' })

/**
 * 工具链体检 + 编队蓝图。
 * 蓝图没有后端演练接口：「预演」在本地列出会创建的成员，确认后才调用应用接口；
 * 适配器没有提供蓝图接口（blueprintSupport.apply === false）时，不渲染导入和预演入口，并说明缺什么。
 */
export function ToolchainSection({
  tools = [],
  capabilities = {},
  blueprints = [],
  loading = false,
  error = null,
  blueprintError = null,
  blueprintSupport = { list: true, apply: true },
  onProbe,
  onApply,
  onRetry = null,
}) {
  const [importError, setImportError] = useState(null)
  const [preview, setPreview] = useState(null)
  const [applying, setApplying] = useState(false)
  const [applyNote, setApplyNote] = useState(null)
  const [probing, setProbing] = useState(false)
  const [probeNote, setProbeNote] = useState(null)

  const byId = new Map(tools.map((tool) => [tool.id || tool.name, tool]))
  const canApply = blueprintSupport?.apply !== false
  const canList = blueprintSupport?.list !== false

  function showPreview(blueprint) {
    setApplyNote(null)
    setPreview({ blueprint, plan: planBlueprint(blueprint) })
  }

  function importBlueprint(event) {
    const file = event.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const result = validateBlueprint(JSON.parse(String(reader.result)))
        setImportError(result.ok ? null : blueprintErrorText(result.reason))
        if (result.ok) showPreview(result.value)
      } catch {
        setImportError(blueprintErrorText('invalid-json'))
      }
    }
    reader.readAsText(file)
  }

  async function confirmApply() {
    if (!preview || applying) return
    setApplying(true)
    setApplyNote(null)
    try {
      const res = await onApply?.({ blueprint: preview.blueprint, confirm: true })
      if (!res || res.ok === false) {
        setApplyNote({ error: true, text: `应用失败：${errorText(res, '后端没有返回结果')}` })
      } else {
        setApplyNote({ error: false, text: `已应用蓝图「${preview.plan.name}」` })
        setPreview(null)
      }
    } catch (caught) {
      setApplyNote({ error: true, text: `应用失败：${errorText(caught?.message ?? caught, '请求异常')}` })
    } finally {
      setApplying(false)
    }
  }

  async function runProbe() {
    if (probing) return
    setProbing(true)
    setProbeNote(null)
    try {
      const res = await onProbe?.({ confirm: true })
      setProbeNote(res && res.ok === false
        ? { error: true, text: `体检失败：${errorText(res, '后端没有返回结果')}` }
        : { error: false, text: '已重新体检' })
    } catch (caught) {
      setProbeNote({ error: true, text: `体检失败：${errorText(caught?.message ?? caught, '请求异常')}` })
    } finally {
      setProbing(false)
    }
  }

  const noTools = tools.length === 0

  return (
    <section className="connections-section" aria-labelledby="connections-toolchain-title" data-toolchain-section="true">
      <header className="connections-section-head">
        <div className="connections-head-copy">
          <IconTile icon={IconSlidersHorizontal} tone="amber" size={32} />
          <div>
            <h2 id="connections-toolchain-title">工具链与蓝图</h2>
            <p className="connections-muted">检测结果会缓存一小段时间；蓝图导入前会校验结构，成员不超过 12 个。</p>
          </div>
        </div>
        <button type="button" className="connections-link" data-toolchain-probe="true" disabled={probing} onClick={() => void runProbe()}>
          {probing ? <IconSpinner size={12} className="dsh-fleet-spin" /> : <IconRefresh size={12} />}
          <span>{probing ? '体检中…' : '重新体检'}</span>
        </button>
      </header>
      {probeNote ? (
        <div className={'connections-callout' + (probeNote.error ? ' connections-callout--error' : '')} role={probeNote.error ? 'alert' : 'status'} data-toolchain-probe-note={probeNote.error ? 'error' : 'ok'}>
          <span>{probeNote.text}</span>
        </div>
      ) : null}
      {loading && noTools ? <SectionSkeleton rows={2} label="正在读取工具链状态…" attr="data-toolchain-skeleton" /> : null}
      {!loading && error && noTools
        ? <InlineError message={`无法读取工具链状态：${error}`} onRetry={onRetry} attr="data-toolchain-error" />
        : null}
      {!loading && !error && noTools ? (
        <p className="connections-muted" data-toolchain-empty="true">还没有体检结果。点「重新体检」检测本机的命令行工具。</p>
      ) : null}
      <div className="connections-tool-grid">
        {TOOL_NAMES.map((name) => {
          const tool = byId.get(name)
          const st = tool?.status || (tool ? (tool.ok ? 'ok' : 'missing') : 'unknown')
          return (
            <div className="connections-tool" key={name}>
              <div className="connections-tool-head">
                <IconTile icon={IconTerminal} tone={st === 'ok' ? 'emerald' : 'slate'} size={20} />
                <strong>{name}</strong>
              </div>
              <span className={`connections-tool-status connections-tool-status--${st}`}>
                {st === 'ok' && <IconCheck size={10} />}
                <span>{TOOL_STATUS_LABELS[st] || st}</span>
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
        {!canApply ? (
          <div className="connections-callout" data-blueprint-unsupported="true">
            <IconInfoCircle size={14} />
            <span>蓝图暂时不可用：当前版本的 SDK 适配器还没有提供读取和应用蓝图的接口（getBlueprints / applyBlueprint），所以这里不显示蓝图库，也没有「预演应用」和导入入口。</span>
          </div>
        ) : (
          <>
            {blueprintError ? <InlineError message={`无法读取蓝图库：${blueprintError}`} onRetry={onRetry} attr="data-blueprint-error" /> : null}
            {blueprints.length > 0 ? (
              <div className="connections-group">
                {blueprints.map((blueprint) => (
                  <article className="connections-row" key={blueprint.id}>
                    <IconTile icon={IconLayers} tone="teal" size={20} />
                    <strong>{blueprint.name}</strong>
                    <span className="connections-chip">{blueprint.members?.length ?? blueprint.steps?.length ?? 0} 个成员</span>
                    <button type="button" className="connections-link" data-blueprint-preview-btn={blueprint.id} onClick={() => showPreview(blueprint)}>预演应用</button>
                  </article>
                ))}
              </div>
            ) : (
              <p className="connections-muted" data-blueprint-empty="true">
                {canList ? '蓝图库是空的。导入 JSON 蓝图后，可以预演并应用。' : '读取蓝图库的接口不可用；仍可导入 JSON 蓝图后预演并应用。'}
              </p>
            )}
            {preview ? (
              <div className="connections-card bp-preview" data-blueprint-preview="true">
                <div className="connections-card-title">
                  <IconLayers size={13} />
                  <span>预演：{preview.plan.name}</span>
                  <span className="connections-chip">{preview.plan.members.length} 个成员</span>
                  {preview.plan.links > 0 ? <span className="connections-chip">{preview.plan.links} 条连线</span> : null}
                </div>
                <ul className="bp-members">
                  {preview.plan.members.map((member) => (
                    <li key={member.key}>
                      <strong>{member.key}</strong>
                      <span className="connections-muted">{member.kind}{member.cwd ? ` · ${member.cwd}` : ''}</span>
                    </li>
                  ))}
                </ul>
                <p className="connections-muted">预演只在本地列出成员，不会创建任何会话；确认后才会真正应用。</p>
                <div className="connections-actions">
                  <button type="button" className="connections-link" data-blueprint-cancel="true" disabled={applying} onClick={() => setPreview(null)}>取消</button>
                  <button type="button" className="connections-primary" data-blueprint-apply-confirm="true" disabled={applying} onClick={() => void confirmApply()}>
                    {applying ? <IconSpinner size={12} className="dsh-fleet-spin" /> : null}
                    <span>{applying ? '应用中…' : '确认应用'}</span>
                  </button>
                </div>
              </div>
            ) : null}
            {applyNote ? (
              <div className={'connections-callout' + (applyNote.error ? ' connections-callout--error' : '')} role={applyNote.error ? 'alert' : 'status'} data-blueprint-note={applyNote.error ? 'error' : 'ok'}>
                <span>{applyNote.text}</span>
              </div>
            ) : null}
            <label className="connections-link connections-upload-btn">
              <IconPlus size={12} />
              <span>导入 JSON 蓝图</span>
              <input type="file" accept="application/json" onChange={importBlueprint} hidden />
            </label>
            {importError && <div className="connections-callout connections-callout--error" role="alert" data-blueprint-import-error="true"><span>蓝图校验失败：{importError}</span></div>}
          </>
        )}
      </div>
    </section>
  )
}
