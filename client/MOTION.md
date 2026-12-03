# Motion in `client/`

`client/` is the FinSight redesign. It is a Next.js 16 App Router app that shares the data layer with `frontend/`.
Rule: an element that replaces a `frontend/` element keeps that element's exact motion.
The design's own motion is used only on elements that are new in the redesign.

## Run it

```bash
cd client
npm install
# Local demo mode: no .env.local and no Clerk keys needed.
NEXT_PUBLIC_DATA_SOURCE=local npx next dev -p 3001 --webpack   # Turbopack + next/font fails on Windows
```

API mode (`NEXT_PUBLIC_DATA_SOURCE=api`) needs the Clerk keys and `NEXT_PUBLIC_API_URL` in `client/.env.local`.
Add `http://localhost:3001` to the backend's `CORS_ALLOWED_ORIGINS`.
Clerk is only mounted in API mode; see `lib/auth.tsx`.

## Shared definitions (`app/globals.css`)

These definitions are copied verbatim from `frontend/app/globals.css`:

| Class / keyframe | Value |
|---|---|
| `@keyframes fadeIn` | opacity 0 → 1 |
| `@keyframes fadeInUp` | opacity 0, translateY(10px) → 1, 0 |
| `.animate-fade-in` | fadeIn .3s cubic-bezier(0.16,1,0.3,1) both |
| `.animate-fade-in-up` | fadeInUp .35s cubic-bezier(0.16,1,0.3,1) both |
| `.glass-card-interactive` | all .3s cubic-bezier(0.16,1,0.3,1); hover translateY(-2px) |
| `animate-pulse`, `animate-ping`, `animate-spin` | Tailwind v4 defaults (2s / 1s / 1s) |

Design component classes carry the motion of the `frontend/` component they replace:

| Design class | Replaces | Motion |
|---|---|---|
| `.btn` | `Button` (button-custom) | all 200ms; `:active` scale(.98); disabled: no press |
| `.btn.instant` | delete buttons that had no transition | none |
| `.btn.nopress` | ghost buttons without a press | no `:active` scale |
| `.in` | `Input` / `Select` | all 200ms |
| `.card` | `Card` | all 200ms, no entrance animation |
| `.seg button`, `.cftabs button` | tab/period switchers | all 150ms |
| `.cffill` | cash-flow progress bars | all 500ms |
| `.qf`, `.slipline` | quick-log fields | 200ms |
| `.sltab` | slip type tabs | 150ms |
| `.slipsel` | account pickers | 200ms |

Tailwind `transition-*` utilities without a duration use 150ms cubic-bezier(0.4,0,0.2,1), the same as in `frontend/`.

## Preserved `frontend/` motion, by screen

| `frontend/` animation | `client/` location |
|---|---|
| **Shell** (`app/page.tsx`, `layout.tsx`) | |
| body `transition-colors duration-200` (theme switch) | `layout.tsx` body |
| init loader: ping ring, pulsing mark, pulsing label | `page.tsx` init loader |
| app root `animate-fade-in` | AppShell root |
| sidebar items `transition-all duration-200`, mobile 150ms | `.nav` items |
| nav icon / count `transition-colors` | same |
| mobile menu toggle `transition-colors`, drawer `animate-fade-in` | `.side` strip + drawer |
| sign-out `transition-all duration-200` | sidebar footer + drawer |
| tab loading: fade-in, `animate-ping opacity-30`, `animate-spin` tile | MainContent loading |
| quick-log focus timers 100ms (+50ms via hotkey) | `ledger-modals.tsx` |
| **Modal** (`components/ui/modal.tsx`) | |
| wrapper `animate-fade-in`, backdrop `transition-opacity` | `.modal`, `.modal-scrim` |
| dialog `animate-fade-in-up` + `transition-all duration-200` | dialog panel / slips |
| close button `transition-all duration-150` | `.x` |
| Esc to close, body scroll lock | same |
| **Auth** | |
| form `animate-fade-in-up`; spinners `animate-spin` | form column |
| errors `animate-fade-in`; OTP view `animate-fade-in` | same |
| demo / back links `transition-colors` | same |
| **Dashboard** | |
| period buttons `transition-all` | `.cftabs` |
| progress bars `transition-all duration-500` | `.cffill` |
| recent-transaction rows `hover transition-colors`; icon `group-hover:scale-105 transition-transform` | Passbook table |
| breakdown legend rows `transition-colors` | "Where your money sits" legend |
| **Accounts** | |
| LIVE dot `animate-pulse` | KPI card |
| card `group transition-all duration-200` | `.lrow` (hover is now background, not border; timing unchanged) |
| accent strip 3→4px `transition-all` | `.lrow` strip |
| icon `group-hover:scale-105 transition-transform` | `.sw` |
| name `transition-colors`; actions `opacity-70 → 100 transition-opacity` | same |
| weight bar `transition-all duration-500` | same |
| type tiles / currency picks `transition-all duration-200` | `.ttile`, `.curpick` |
| detected badge `animate-fade-in` | same |
| colour swatches `transition-all scale-110 / hover:scale-105` | `.cswatch` |
| emblem tiles `transition-all scale-102` | `.etile` |
| reconcile + delete modals | Modal motion (see above) |
| **Transactions** | |
| search `transition-all`, selects `transition-colors` | filter bar |
| type filter `transition-all` | `.seg` |
| row hover `transition-colors`, description `group-hover` colour | ledger rows |
| delete `opacity-0 group-hover:opacity-100 transition-all` | same |
| quick-log input / receipt `transition-all duration-200`; status, note, chips, format toggle `transition-colors`; guide `animate-fade-in` | quick-log palette |
| category tiles `transition-all scale-102` | `.ctile` |
| amount field `transition-all duration-200` | `.slipamt` |
| **Net worth** | |
| range buttons `transition-all` | `.cftabs` in band |
| chart/table toggle (Button) | `btn sm onband` |
| recharts Line `isAnimationActive={false}` | same |
| deletes: no transition | `.btn.instant` |
| **Investments** | |
| trade-type control `transition-all duration-200` | seg buttons in trade sheet |
| deletes: no transition | `.btn.instant` |
| **Analytics** (computation copied verbatim) | |
| Pie 600ms ease-out, `key={categoryMonth}` | same |
| Bars 600ms | same |
| Areas 500ms, `key={trendMode}` / `key={balanceTrendMode}` | same |
| KPI `key={selectedMonth} animate-fade-in` | same |
| month nav `transition-all` | same |
| skeleton `animate-pulse` + fade-in | same |
| legend / largest-expense rows `transition-colors`; top category bars `transition-all duration-500` | same |
| **Settings** | |
| theme toggle `transition-all duration-200` | Data & settings `.seg` |

## Design motion, used only on new elements

| Element | Motion |
|---|---|
| nav `.tab` marker | tabIn |
| stacked allocation bars `.gx` (dashboard, investments, analytics) | growX |
| "Needs a look" `.todo-row` / `.todo-dot` | rowIn / dsPulse |
| auth passbook art | float + slam (BALANCED stamp) |
| account preview `.pbook` | float, hover tilt |
| toast | toastIn |
| header quick-log trigger `.qltrig` | hover lift |
| transfer swap `.rswap` | rotate |

These elements honour `prefers-reduced-motion`. `frontend/` motion is not affected by that rule because `frontend/` had none.

## Design motion not applied (it would have replaced existing motion)

- **Dropped from counterpart elements:** rise (cards), rowIn (ledger rows), stampIn, sheetIn / slip spring, the .2s modal fade, draw / growY (charts), growX on `.cffill`, shake (errors), the `.nwview` fade, and the `.btn` .18s / scale(.96) press.
- **Global reduced-motion kill-switch:** not adopted.
- **Recharts kept:** the design's CSS/SVG charts are not used.

## Design-accuracy pass (artifact as ground truth)

Every screen and dialog was rebuilt against the design's markup. Motion on elements that
still exist is unchanged. Changes to motion, by cause:

**Elements the design replaces, with timings carried over**
- Analytics category donut (600ms ease-out, keyed by month) → stacked bar `.rc-mix`, 600ms ease-out, keyed by month.
- Analytics income/expense bars (600ms) → `.bars .b.rc-bar`, 600ms, keyed by Day/Month/Year.
- Analytics balance area (500ms, keyed by mode) → SVG `<g class="rc-area">`, 500ms reveal, keyed by Day/Month/Year.
- Net worth line chart (animation off) → SVG path, still not animated.
- Transaction / transfer slip account selects (`.slipsel`, 200ms) → `.ddbtn` dropdowns (design CSS).
- Transaction slip category tiles (`transition-all`, scale-102) → category dropdown (design CSS).

**Motion lost because the design removes the element**
- Transactions: row delete button fade (`opacity-0 group-hover:opacity-100`). Entries are deleted from their slip.
- Analytics: separate "spending over time" chart (500ms area, keyed by mode) and its own Day/Month/Year toggle; folded into "Money in and out over time".
- Quick log: sample-prompt chips (`transition-colors`), "Show format" toggle (`transition-colors`) and format guide (`animate-fade-in`), and the note-row icon colour transition.
- Sign in: the Sign in / Create account `.seg` toggle (150ms); the design switches with text links (`.btn.link`).
- Delete-transaction sheet: replaced by the shared confirm sheet (same ModalShell motion).
- Earlier in this pass: dashboard passbook icon hover scale; account accent strip, weight bar, LIVE dot pulse and actions fade; the balance-difference sheet.

**Design motion still not applied**
- `stampIn` on every `.stamp` (it also leaves stamps at -2°, so the slip stub stamp
  shows its CSS -8° here); `draw` / `fadein` on the cash history; `growY` 700ms on bars.
