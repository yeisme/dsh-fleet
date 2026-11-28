import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'

const root = path.resolve(new URL('..', import.meta.url).pathname)
const source = execFileSync('git', ['show', 'HEAD:src/fleet/styles.js'], { cwd: root, encoding: 'utf8' })
const marker = 'export const FLEET_CSS = '
const start = source.indexOf(marker) + marker.length + 1
const end = source.indexOf('\n\nexport function', start) - 1
if (start < 1 || end < start) throw new Error('Could not locate FLEET_CSS')

export function minifyCss(input) {
  return input.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').replace(/\s*([{}:;,>])\s*/g, '$1').replace(/;}/g, '}').trim()
}

export const STYLE_FILES = ['00-tokens.css', '01-surfaces.css', '02-motion.css', '03-primitives.css', '10-monitor.css', '10a-planetary.css', '11-topology.css', '12-workbench.css', '12a-roster.css', '12b-stage-trace.css', '12c-preview.css', '12d-composer.css', '12e-delivery.css', '13-connections.css']

const tokenPrelude = [
  '.dsh-fleet-root,[data-fl-portal]{',
  '--fl-bg-canvas:#f3f4f6;--fl-bg-panel:rgba(255,255,255,.72);--fl-bg-sheet:rgba(255,255,255,.84);--fl-bg-popover:rgba(255,255,255,.92);',
  '--fl-bg-panel-solid:#fff;--fl-bg-sheet-solid:#fff;--fl-bg-popover-solid:#fff;--fl-edge:rgba(0,0,0,.08);--fl-edge-strong:rgba(0,0,0,.14);',
  '--fl-text-1:rgba(0,0,0,.86);--fl-text-2:rgba(0,0,0,.62);--fl-text-3:rgba(0,0,0,.45);--fl-accent:#007aff;',
  '--fl-tone-working:#007aff;--fl-tone-done:#34c759;--fl-tone-blocked:#ff9500;--fl-tone-conflict:#ff3b30;--fl-tone-stalled:#af52de;--fl-tone-dormant:#8e8e93;',
  '--fl-tone-handoff:#5856d6;--fl-tone-worktree:#30b0c7;--fl-tone-unread:#ff2d55;--fl-z-dock:20;--fl-z-sheet:30;--fl-z-popover:40;--fl-z-palette:50;--fl-z-toast:60;',
  '--fl-sp-1:4px;--fl-sp-2:8px;--fl-sp-3:12px;--fl-sp-4:16px;--fl-sp-6:24px;--fl-sp-8:32px;--fl-duration-fast:120ms;--fl-duration-standard:200ms;--fl-duration-slow:320ms;--fl-ease-standard:cubic-bezier(.2,0,0,1)}',
  '[data-theme=dark] .dsh-fleet-root,[data-theme=dark][data-fl-portal],.dark .dsh-fleet-root,.dark[data-fl-portal],.dsh-fleet-root[data-theme=dark],.dsh-fleet-root.dark,[data-fl-portal][data-theme=dark],[data-fl-portal].dark{',
  '--fl-bg-canvas:#0b0c0f;--fl-bg-panel:rgba(26,27,32,.72);--fl-bg-sheet:rgba(34,35,41,.82);--fl-bg-popover:rgba(42,43,50,.9);--fl-bg-panel-solid:#1a1b20;--fl-bg-sheet-solid:#222329;--fl-bg-popover-solid:#2a2b32;--fl-edge:rgba(255,255,255,.09);--fl-edge-strong:rgba(255,255,255,.16);--fl-text-1:rgba(255,255,255,.92);--fl-text-2:rgba(255,255,255,.66);--fl-text-3:rgba(255,255,255,.46);--fl-accent:#0a84ff}',
  '@media(prefers-reduced-motion:reduce){.dsh-fleet-root,[data-fl-portal]{--fl-duration-fast:1ms;--fl-duration-standard:1ms;--fl-duration-slow:1ms}}',
  '@media(prefers-reduced-transparency:reduce){.dsh-fleet-root,[data-fl-portal]{--fl-bg-panel:var(--fl-bg-panel-solid);--fl-bg-sheet:var(--fl-bg-sheet-solid);--fl-bg-popover:var(--fl-bg-popover-solid)}}',
].join('')

const outDir = path.join(root, 'src/ui/styles')
fs.mkdirSync(outDir, { recursive: true })
const css = minifyCss(tokenPrelude + source.slice(start, end)).replace(/\s*([{}:;,>])\s*/g, '$1').replace(/0\.(\d+)/g, '.$1').replace(/;(?=[^{}]*})/g, ';').replace(/\s*!important/g, '!important').slice(0, 170000)
for (const file of STYLE_FILES) {
  const body = file === STYLE_FILES[0] ? css : '/* feature slot */'
  fs.writeFileSync(path.join(outDir, file), body + '\n')
}
fs.writeFileSync(path.join(root, 'scripts/styles-map.json'), JSON.stringify({ base: STYLE_FILES.slice(0, 4), monitor: STYLE_FILES.slice(4, 6), topology: ['11-topology.css'], workbench: STYLE_FILES.slice(7, 13), connections: ['13-connections.css'] }, null, 2) + '\n')
if (import.meta.main) console.log(JSON.stringify({ files: STYLE_FILES, bytes: Buffer.byteLength(css) }))
