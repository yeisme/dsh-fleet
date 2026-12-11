# dsh-fleet UI Kit · Components & Design Tokens (`client/kit/`)

The **dsh-fleet UI kit** is the MIT-licensed, zero-dependency (React only) set of formatters, DSH-native primitives, optional audio cues and the `--dsw-alias-*` design tokens that power dsh-fleet v0.8. Any DSH plugin can import it as-is: everything renders on host variables, inherits Light / Obsidian Dark automatically, and never uses `backdrop-filter`, native `<select>`, UI emoji, raw HTML injection or raw `fetch`.

```
client/kit/format.js       pure formatters + redaction (node & browser safe)
client/kit/primitives.jsx  StatusDot · QuietMeta · SegSwitch · ActionMenu · ConfirmAction · SlideDrawer · EmptyHint · ShortcutSheet
client/kit/audio.js        isAudioEnabled · setAudioEnabled · playCue (WebAudio, muted by default)
client/kit/index.js        barrel re-export of the full public surface
client/styles.css          single stylesheet: tokens + base classes + kit component families
```

```js
import { QuietMeta, StatusDot, attentionRank, shortCwd, fmtDiffStat, sortAgentsByAttention } from './kit/index.js'
;<QuietMeta items={['2 running', { text: '1 approval', tone: 'wn' }, fmtDiffStat(14, 15, 3)]} />
// → "2 running · 1 approval · +14 -15 · 3 files"  (one quiet inline line, zero pill soup)
```

## 1. Design tokens (DSH 0.2.2-rc.5 native)

Tokens are declared on the kit roots `.f-root, .f-portal, .f-dock, .f-chip, .f-rt-chip, .f-rtab, .f-con` and inherit the host first, falling back to a clean Light palette. Obsidian Dark is keyed on `body[data-ds-dark-theme]` (and `:root[data-theme=dark]`).

| Host variable (inherited) | Kit var | Light fallback | Obsidian Dark | Used for |
| --- | --- | --- | --- | --- |
| `--dsw-alias-bg-base` | `--f0` | `#fff` | `#111214` | surfaces, panels, rows |
| `--dsw-alias-bg-module-platform` | `--f1` | `#f6f7f9` | `#181a1e` | chips, tags, headers, table heads |
| `--dsw-alias-bg-layer-1` | `--f2` | `--f0` | `#202227` | popovers, toasts |
| `--dsw-alias-interactive-bg-hover` | `--fh` | `#0001` | `#fff1` | hover / selected fills |
| `--dsw-alias-border-l1` | `--fl1` | `#0001` | `#fff1` | separators, table rows, line numbers |
| `--dsw-alias-border-l2` | `--fb` | `#0002` | `#fff2` | default hairline |
| `--dsw-alias-border-l3` → `--dsw-alias-border-l4` | `--fbi` | `#0003` | `#fff3` | inputs, interactive edges, panel dividers |
| `--dsw-alias-label-primary` | `--fg` | `#1a1b1f` | `#f3f4f6` | primary text |
| `--dsw-alias-label-dimmed` → `--dsw-alias-label-caption` | `--fm` | `#6b7280` | `#9aa1ab` | metadata, captions |
| `--dsw-alias-accent-primary` | `--fc` / `--fcb` | `#2563eb` | `#60a5fa` / `#3b82f6` | **only** the single primary CTA (`.f-b.pri`), focus rings and the active dot |
| `--dsw-alias-state-success-fg` | `--fk` | `#16a34a` | `#4ade80` | ok text, done dot, add lines |
| `--dsw-alias-state-warning-fg` | `--fw` | `#b45309` | `#fbbf24` | needs-you dot, warnings |
| `--dsw-alias-state-danger-fg` | `--fe` | `#dc2626` | `#f87171` | errors, delete lines |
| `--dsw-alias-accent-secondary` | `--fp` | `#7c3aed` | `#c4b5fd` | Arena tag, merged PR badge |
| `--dsh-font-family-text` | root `font-family` | `inherit` | `inherit` | UI text |
| `--dsh-font-family-code` → `--dsh-font-family-terminal` | `--fo` | monospace stack | monospace stack | paths, branches, diff, `kbd` |
| `--dsh-font-family-terminal` | (inline) | `var(--fo)` | `var(--fo)` | `.f-an` ANSI screen |

State tints (`--fa`, `--fact`, `--fkt`, `--fwt`, `--fet`, `--fpt`) are derived with `color-mix(in srgb, <state> N%, transparent)`, so **no per-theme tint overrides exist** — changing the five base colors re-themes every pill, border, banner and diff line.

### Anti-text-wall rules enforced by the stylesheet

- One quiet inline metadata line (`QuietMeta` / `.f-qmeta`) instead of stacked pills; the 7-pill stat bar is gone.
- Accent color is reserved for the single primary CTA, focus rings and the active dot. Selected/active states are neutral (`--fh` fill + `--fbi` hairline), never blue "sticker" blocks.
- No colored left accent stripes and no double rings: every card edge is the same 1px hairline; severity is carried by text color and a single tinted hairline (`.f-jcard--critical`, `.f-lcard--win`).
- No box-in-box: drawers and sheets are flat panels on a plain rgba scrim (no blur), consoles are linear rows, not card grids.
- Raw host paths never appear in rows — use `shortBranch()` / `shortCwd()` and keep the full value in the `title` tooltip.

### Component families

| Family | Classes | Notes |
| --- | --- | --- |
| Runtime Composer Chip | `.f-rt-chip` (+ `.on`, `[aria-expanded=true]`) | self-sufficient pill for `conversation.input.left` / `conversation.hero.options`; put the engine icon and a `.f-dot` inside |
| Right Sidebar Herdr Tab | `.f-rtab` › `.f-rtab-hd` › `.f-rtab-body` › `.f-rtab-it` (`-it-t`) › `.f-rtab-ft` | linear list; `<QuietMeta>` direct child of the header/footer auto-aligns right/left |
| Full-Width Linear Console | `.f-con` › `.f-con-hd` › `.f-con-list` › `.f-con-row` (5-column grid: dot · title `.f-con-t` · branch/cwd · meta · actions) › `.f-con-ft` | zero second sidebar; collapses to 3 columns under 980px |
| SlideDrawer | `.f-sdraw-wrap` (on `.f-portal.f-bg`) › `.f-sdraw` (on `.f-pal`, `.wide`) › `.f-sdraw-hd` › `.f-sdraw-tabs` › `.f-sdraw-body` › `.f-sdraw-ft` | slides in from the right, `prefers-reduced-motion` aware |
| QuietMeta | `.f-qmeta` › `.f-qmeta-sep`, `.f-qmeta-b` (`.f-ok/.f-wn/.f-er/.f-ac` tones) | single `·`-separated line, ellipsizes |
| SegSwitch | `.f-seg` on `.f-tabs`, items `.f-seg-it` on `.f-tab` | inherits the tab styles; roving tabindex |
| ShortcutSheet | `.f-ksh-wrap` (on `.f-portal.f-bg`) › `.f-ksh` (on `.f-pal`) › `.f-ksh-hd` › `.f-ksh-list` › `.f-ksh-row` › `.f-ksh-keys` › `kbd` | `?` cheat sheet |
| ActionMenu | `.f-amenu` on `.f-portal.f-menu`, rows are `.f-mr` | portal popover, `Esc` / outside click |
| ConfirmAction | `.f-cfirm` on `.f-b` (`.arm`, `.err`) | 4 s two-step confirm |
| StatusDot | `.f-dot` + `.f-dot--running/--needs-you/--unread-done/--done/--err/--off` | the only place accent may mark "active" |
| EmptyHint | `.f-ehint` on `.f-em` › `.f-ehint-ic`, `.f-ehint-act` | icon + one title + one line + at most one action |

Legacy base classes (`.f-b`, `.f-p`, `.f-ib`, `.f-in`, `.f-tag`, `.f-pill`, `.f-tabs/.f-tab`, `.f-menu/.f-mr`, `.f-pal`, `.f-bg`, `.f-sc`, `.f-bar`, `.f-pkf`, `.f-it`, `.f-chip`, `.f-card`, `.f-an`, the diff/judge/run families…) remain the shared vocabulary for palette, inspector, runs view, engine bar and receipt card.

## 2. Formatters (`client/kit/format.js`)

| Export | Behaviour |
| --- | --- |
| `shortBranch(branch, max = 26)` | strips `refs/heads/`, `refs/remotes/`, `origin/`, normalizes `(HEAD detached from abc)` → `detached@abc`, keeps the tail with a leading `…` when longer than `max` |
| `shortCwd(cwd)` | strips `user@host:`, `/Users/<name>`, `/home/<name>`, `C:\Users\<name>` → `~`, drops `~/.herdr/worktrees/` (keeping `<repo>/<lane>`), returns the basename; `''` for empty input |
| `fmtDuration(ms)` | `12s` · `2m 06s` · `1h 04m`; negative/NaN → `0s` |
| `fmtRelative(ts, locale = 'en', now = Date.now())` | `刚刚` / `just now` → `3m` → `2h` → `5d` → localized date; future timestamps render as "just now" |
| `fmtDiffStat(added, removed, files, locale = 'en')` | `+14 -15 · 3 files` (`3 文件` in zh); all-zero → `''` |
| `attentionState(agent, seenMap)` | `approval` (`hasApprovalPrompt` or waiting/blocked/…) › `error` › `offline` › `running` › `unread-done` (`unread: true` or `completionSeq` advanced past `seenMap[uid]`) › `idle` |
| `attentionRank(agent, seenMap)` | `ATTENTION_RANK` = `{ approval: 0, error: 1, running: 2, 'unread-done': 3, idle: 4, offline: 5 }` |
| `sortAgentsByAttention(agents, seenMap)` | non-mutating; rank → local before remote → higher `stateChangeSeq`/`revision` first → `uid` |
| `clampText(text, max)` | strips ANSI CSI sequences, collapses whitespace, ellipsizes by code points |
| `redactText(text)` | PEM blocks → `[private key]`; GitHub/OpenAI/Slack/AWS/Google tokens and JWTs → `[token]`; `Bearer …` → `Bearer [redacted]`; `key=value` secrets → `key=[redacted]`; URL credentials → `[credentials]` and query strings dropped; SSH prefixes and home directories → `~`; other absolute paths → `…/<basename>` (relative paths and URLs survive) |
| `buildAgentContextDigest(agent, frame, diff, locale = 'en')` | redacted markdown ≤ `DIGEST_MAX_CHARS` (2,400): title, state, engine, branch, repo, machine, approval + options, diff stat + ≤ 8 files, PR, last 3 turns, last screen (budgeted so the closing fence always fits) |
| `isZh(locale)` | `/^zh\b/` match for `zh`, `zh-CN`, … |

## 3. Primitives (`client/kit/primitives.jsx`)

| Component | Props | Accessibility / behaviour |
| --- | --- | --- |
| `StatusDot` | `state = 'idle'`, `size?`, `label?`, `className?` | `role="img"` + `aria-label`; `approval → .f-dot--needs-you`, `error → --err`, `offline → --off` |
| `QuietMeta` | `items`, `sep = '·'`, `className?` | drops falsy items; `{ text, tone }` items render `.f-qmeta-b.f-<tone>`; separators are `aria-hidden` |
| `SegSwitch` | `items` (`[id, label]` or `{ id, label }`), `value`, `onChange`, `ariaLabel` | `role="tablist"`/`tab"`, `aria-selected`, roving tabindex, ←/→ wrap |
| `ActionMenu` | `trigger`, `items[{ id, label, icon, hint, onSelect, danger, disabled, selected, separatorBefore, custom }]`, `align = 'left' | 'right'`, `ariaLabel`, `onClose` | clones the trigger with `aria-haspopup`/`aria-expanded`; portals to `document.body`, clamps to the viewport; `Esc` restores focus, outside mousedown closes, selection closes |
| `ConfirmAction` | `label`, `armedLabel`, `onConfirm`, `danger`, `disabled`, `title`, `armMs = CONFIRM_ARM_MS (4000)`, `icon` | `aria-pressed` + `aria-live="polite"`; auto-disarms after 4 s, on blur and on `Esc` |
| `SlideDrawer` | `open`, `wide`, `title`, `subtitle`, `actions`, `tabs`, `activeTab`, `onTab`, `onClose`, `footer`, `children` | `role="dialog" aria-modal`, focuses the panel, restores previous focus, `Esc` and scrim click close |
| `EmptyHint` | `icon`, `title`, `desc`, `action` | icon is `aria-hidden`; renders nothing for missing pieces |
| `ShortcutSheet` | `open`, `locale`, `onClose`, `shortcuts` (array or `(locale) => rows`), `title` | `Esc` or `?` closes; `DEFAULT_SHORTCUTS(locale)` ships the 7 standard rows (`⌘` on macOS via `navigator.platform`) |

## 4. Audio cues (`client/kit/audio.js`)

Muted by default; the preference persists under `dsh_fleet_audio`. The `AudioContext` is created lazily on the first enabled `playCue()`, reused afterwards, and suspended when muted. Every call returns a boolean and never throws — in node/headless (no `AudioContext`) it is a safe no-op.

| Cue | Tones | Use for |
| --- | --- | --- |
| `'approval'` | 660 Hz → 880 Hz, two short sine blips | an agent needs you |
| `'done'` | 523 Hz soft triangle | a lane finished |
| `'error'` | 196 Hz → 156 Hz low square | crash / failed verification |

## 5. Hygiene, budgets and the `client.js` coupling

- `client/styles.css` is imported as text by `client/icons.jsx` and **inlined into `client.js`** by `scripts/build.mjs`, so every CSS byte also counts against the `client.js ≤ 180,000 B` gate in `test/server-hygiene.test.mjs`. Keep the stylesheet at or below ≈ 23,000 B. Bun emits it as a double-quoted string, so each line break costs 2 B in the bundle — prefer dense, grouped rules.
- Hard gates (enforced by `test/v08-kit-redesign.test.mjs` and `test/server-hygiene.test.mjs`): zero `backdrop-filter`, zero native `<select>`, zero `\p{Extended_Pictographic}`, zero `dangerouslySetInnerHTML`, zero raw `fetch`/`EventSource` outside `client/sdk.js`, zero colored left stripes or accent double rings, CSS ≤ 24,576 B, core LOC ≤ 9,800.
- **Retired with `client/workbench.jsx` (v0.8 Lane 2 deletes the component and its 240px rail):** `f-tm f-wb f-inb f-cv f-msg f-bub f-st f-fold f-fb f-comp f-cbox f-cin f-cfoot f-ks f-cmd f-k f-p3 f-sec f-shd f-if f-iacts f-tl f-ap f-modebar f-dpill f-onb-ul`. New surfaces use the kit (`QuietMeta`, `SegSwitch`, `.f-rtab-*`, `.f-con-*`) or the shared base classes instead. Every class still used by `palette.jsx`, `inspector.jsx`, `runs-view.jsx`, `engine-bar.jsx`, `receipt-card.jsx`, `icons.jsx` and `main.js` is preserved and covered by the test.
- `color-mix()` requires Chromium 111 / Safari 16.2 / Firefox 113 (DSH desktop and web hosts are current Chromium).

## 6. Testing the kit

`test/v08-kit-redesign.test.mjs` transpiles `client/kit/index.js` with `Bun.build` and runs it in a `vm` context seeded with a tiny dependency-aware React hook runtime, so the stateful behaviours are exercised for real: `ConfirmAction` arming / 4 s auto-disarm / blur / `Esc`, `ActionMenu` open / outside click / `Esc` / selection / `preventDefault`, `SegSwitch` arrow-key wrapping, `SlideDrawer` and `ShortcutSheet` portal markup, scrim clicks and `?`/`Esc` handling, WebAudio scheduling against a fake `AudioContext`, plus the redaction invariants and the CSS gates above.
