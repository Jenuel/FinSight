# Motion

The animation and transition spec for `client/`: shared tokens, per-class timings, and per-screen motion.
Read this before changing any animation, transition or component class in `client/app/globals.css`.

## Rules
- The timings below are fixed. Keep keyframes, duration, easing, delay and trigger exactly as listed when you change an element.
- Two kinds of motion exist:
  - **Interface motion**: the transitions and fade-ins in the tables below. Not affected by `prefers-reduced-motion`.
  - **Decorative motion**: the elements in [Decorative motion](#decorative-motion). These honour `prefers-reduced-motion` (`@media` block at the end of `globals.css`).
- Don't add a global reduced-motion kill-switch, and don't add new entrance animations to cards, rows, sheets or errors (no rise, rowIn, sheetIn/spring, stampIn, shake).
- Charts on the net worth page are not animated.
- Comments in `globals.css` mark decorative rules as "design motion (new element)".

## Tokens (`app/globals.css`)
| Class / keyframe | Value |
|---|---|
| `@keyframes fadeIn` | opacity 0 → 1 |
| `@keyframes fadeInUp` | opacity 0, translateY(10px) → 1, 0 |
| `.animate-fade-in` | fadeIn .3s cubic-bezier(0.16,1,0.3,1) both |
| `.animate-fade-in-up` | fadeInUp .35s cubic-bezier(0.16,1,0.3,1) both |
| `animate-pulse`, `animate-ping`, `animate-spin` | Tailwind v4 defaults (2s / 1s / 1s) |
| `--ease-tw` | cubic-bezier(0.4,0,0.2,1); also the default for Tailwind `transition-*` utilities without a duration (150ms) |

## Component classes
| Class | Used for | Motion |
|---|---|---|
| `.btn` | buttons | all 200ms; `:active` scale(.98); no press when disabled |
| `.btn.instant` | delete buttons in lists | none |
| `.btn.nopress` | ghost buttons without a press | no `:active` scale |
| `.in` | inputs and selects | all 200ms |
| `.card` | cards | all 200ms, no entrance animation |
| `.seg button`, `.cftabs button` | segmented / period switchers | all 150ms |
| `.cffill` | cash-flow progress bars | all 500ms |
| `.qf`, `.slipline` | quick-log and slip fields | all 200ms |
| `.sltab` | slip type tabs | all 150ms |
| `.ddbtn` | account and category dropdowns in slips | all 200ms |
| `.slipamt` | slip amount field | all 200ms |
| `.ttile`, `.curpick` | account type tiles, currency picks | all 200ms |
| `.cswatch` | colour swatches | transition-all; selected scale 1.10, hover 1.05 |
| emblem picks (account form) | icon choice | all 150ms; selected scale 1.02 |
| `.x` | close button | all 150ms |

## By screen
| Element | Motion |
|---|---|
| **Shell** (`app/page.tsx`, `app/layout.tsx`) | |
| body (theme switch) | `transition-colors duration-200` |
| init loader | ping ring, pulsing mark, pulsing label |
| app root | `animate-fade-in` |
| sidebar items (`.nav`) | all 200ms; mobile drawer items 150ms |
| nav icon / count | `transition-colors` |
| mobile menu toggle / drawer | `transition-colors` / `animate-fade-in` |
| sign-out | all 200ms |
| tab loading | fade-in container, `animate-ping opacity-30` ring, `animate-spin` tile |
| quick-log focus | focus after 100ms (+50ms when opened by the `N` hotkey) |
| **Dialogs** (`components/ui/modal.tsx`) | |
| wrapper / backdrop (`.modal`, `.modal-scrim`) | `animate-fade-in` / `transition-opacity` |
| dialog panel, slips, sheets | `animate-fade-in-up` + all 200ms |
| behaviour | Esc closes, body scroll locked |
| **Sign in** | |
| form column | `animate-fade-in-up`; spinners `animate-spin` |
| errors, code-entry view | `animate-fade-in` |
| demo / back links | `transition-colors` |
| **Dashboard** | |
| period buttons | `.cftabs` |
| progress bars | `.cffill` |
| recent-entries rows, "where your money sits" legend | `transition-colors` |
| **Accounts** | |
| rows (`.lrow`) | hover background, all 200ms; swatch tile (`.sw`) group-hover scale 1.05; name `transition-colors` |
| type suggestion badge | `animate-fade-in` |
| **Transactions** | |
| search / selects | `transition-all` / `transition-colors` |
| type filter | `.seg` |
| rows | hover `transition-colors`, description colour on group hover |
| quick-log input and receipt | all 200ms; status line `transition-colors` |
| **Net worth** | |
| range buttons | `.cftabs` in the band |
| chart | not animated |
| deletes | `.btn.instant` |
| **Investments** | |
| trade-type control | all 200ms (`.seg`) |
| deletes | `.btn.instant` |
| **Analytics** | |
| category mix (`.rc-mix`) | 600ms ease-out, re-keyed by month |
| income/expense bars (`.rc-bar`) | 600ms, re-keyed by Day/Month/Year |
| balance area (`.rc-area`) | 500ms reveal, re-keyed by Day/Month/Year |
| summary figures | `animate-fade-in`, re-keyed by month |
| month nav | `transition-all` |
| skeleton | `animate-pulse` + fade-in |
| legend / largest-expense rows; top-category bars | `transition-colors`; all 500ms |
| **Data & settings** | |
| theme toggle | `.seg` |

## Decorative motion
Honours `prefers-reduced-motion`.

| Element | Motion |
|---|---|
| nav `.tab` marker | tabIn |
| stacked allocation bars `.gx` (dashboard, investments, analytics) | growX .8s |
| "Needs a look" `.todo-row` / `.todo-dot` | rowIn .4s, staggered 40ms / dsPulse 2s |
| sign-in passbook art | float + slam ("BALANCED" stamp) |
| account preview `.pbook` | float 5s, hover tilt |
| toast | toastIn .45s |
| header quick-log trigger `.qltrig` | hover lift |
| transfer swap `.rswap` | rotate |
