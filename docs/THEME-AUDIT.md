# Theme audit (16 Dec 2026, branch 7.1)

Scope: every component and page outside `src/components/meetings/**` and `src/app/(app)/meetings/**` (branch 7.3). The system itself was also redesigned the same day (DESIGN.md "Decision, 16 Dec 2026: an Apple-like look").

Greps run: hard-coded colours (`#hex`, `rgb(`, `hsl(`, `oklch(`), arbitrary Tailwind values (`text-[`, `bg-[`, `rounded-[`, `shadow-[`, `p-[`/`m-[` px), raw palette classes (`gray-`, `zinc-`, `blue-` …), inline style colours, repeated one-off controls.

Result up front: the codebase was already token-clean. Raw palette classes: 0 (the palette is cleared in `@theme`). Hard-coded colours that remain are deliberate content or brand: page covers (`lib/page-options.ts`, `Cover.tsx`), the Google logo, print/export/email CSS, a signature canvas, collaborator cursor colours, video poster scrims.

| Area | File(s) | Issue | Fix | Status |
|---|---|---|---|---|
| Controls | `OrgAnalyticsToggle`, `OrgMembers`, `OrgTeamspaces`, `SettingsEditor`, `autosave` | The same 300-character switch class pasted 5 times | One `ui/Switch` (native checkbox, `role="switch"`) | fixed |
| Controls | `PageMenu` (16 × 28 track), `CalcBlock` (button, 20 × 36) | Two more switches with different sizes | `SwitchTrack` and `Switch` from `ui/Switch` (32 × 20) | fixed |
| Controls | 16 files (`autosave`, `BulkAddDialog`, `DateReminder`, `cell-registry`, `SettingsEditor`, `ProofView`, `widgets`, `RepeatMenu`, `TeamspaceView`, `editor/components/Settings`, `ButtonConfig`, `GraphBlock`, `CalcBlock`, `toolbar/styles`, `ImportSpreadsheetDialog`, `SharePopover`) | Each defined its own select/field class (h-7, h-8, h-11; text-sm or base; px-1.5 to px-3) | `selectClass` / `selectAutoClass` in `ui/Input` (32 px, 44 on phones) | fixed |
| Controls | `InviteDialog`, `widgets`, `toolbar/styles` | Three checkbox size constants (+ 30 inline `accent-accent` / `accent-(--accent)` spellings) | `checkClass` in `ui/Input` for the constants; inline spellings left (identical result) | partly |
| Avatars | `ProfileSettings`, `TeamChip`, `AccountMenu`, `database/cells`, `InboxList` | Five avatar implementations; font sizes `text-[9px]`, `[10px]`, `[11px]` | One `ui/Avatar` (xs 20 … xl 56, optional per-person tint, 12 px minimum) | fixed (`TeamChip` re-exports it for meetings) |
| Type | `InboxList` badge, avatars | 6 `text-[Npx]` values below the 12 px minimum | token sizes | fixed |
| Radius | `AccountMenu` | `rounded-[14px]`, `[8px]`, `[10px]` | `rounded-md`, `rounded-sm` | fixed |
| Shadow | `Shell` app switcher | Arbitrary inset and ring shadows in oklch | Pill segmented control with `shadow-sm` | fixed |
| Segmented controls | `SettingsEditor`, `CalendarView`, `BulkBar`, `WorkloadView`, `TimelineView`, `CalcBlock`, `GraphBlock` (×2) | Square 6 px segmented controls, each re-spelled | One look: `rounded-full bg-active` track, raised pill for the chosen item | fixed (class-level; a shared component is the 7.2 follow-up) |
| Focus | 7 inputs/selects, `.pbs-page-picker` | `outline-accent-soft` (12 % accent, hard to see) | `--accent-ring` token (35 %, 3 px) | fixed |
| Effects | `effects.css`, `globals.css`, `CommandPalette`, `DashboardPageView`, `ProgressBar` | Button gradient + glow, card lift, KPI sheen, palette glow and gradient hairline, progress sheen, grain, top highlights | Removed. `effects.css` is now flat; a test pins it | fixed |
| Preview swatches | `SettingsEditor` theme cards and accent dots | Mini previews showed the old palette | Updated to the new values | fixed |
| Meta | `layout.tsx` | Dark `theme-color` `#18191c` | `#000000` | fixed |
| Font | `appearance.ts`, `fonts.ts`, `globals.css` | Inter as the chrome face, preloaded | System stack; Inter and Switzer remain choices only, no preload | fixed |
| Helper text | `SharePopover` ("Only people added can open this page with the link." under "Restricted") | Restates the label | left: it states the consequence of the choice | left |
| Tables | `database/**`: ~100 arbitrary layout values (`pl-[132px]` label gutters, `w-[min(36rem,…)]`), 30 inline `style` colours (`TAG_BG[...]` chips, tints) | Layout numbers, tag colours from the registry | left; tokens already, listed for 7.2 | 7.2 |
| Meetings | `components/meetings/**` | Not touched. They inherit tokens and `ui/*`; `Notes.tsx` has `oklch(0.62 0.19 293)` for the AI marker | owner of 7.3 to map to `purple` tag tokens | 7.3 |

Counts (outside meetings): 38 issues found, 33 fixed, 5 left (30 inline `accent-*` spellings counted once; table layout numbers counted once; helper text; two for 7.2/7.3 listed above).
