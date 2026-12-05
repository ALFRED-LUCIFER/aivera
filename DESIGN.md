# Credalent design system: the case file

Source of truth: the "Design system foundations" artboard in the claude.ai Design canvas "Credalent — Evidence Intelligence" (v0.1, 18 Nov 2026), copied with every screen artboard into [`docs/01-design/artboards/`](docs/01-design/artboards/). Every screen artboard is the spec for its screen; build from the file, not from this summary (AGENTS.md section 4). [`docs/01-design/screens.md`](docs/01-design/screens.md) maps them.

**Ink does the work:** text, actions, scores and selection, in the black and white of the logo. **The highlighter marks cited evidence and nothing else.** The logo is the one fixed exception: its tick is drawn in the highlighter (the Logo artboard: ink tile, white C, highlighter tick; corner radius and clear space a quarter of the tile, smallest 20 px). The website alone, as the Landing artboard draws it, also lays it on "evidence" in the headline and on "what they have done" in the claims-tests-work line: both name what Credalent counts as evidence. The candidate home hero (CHome artboard) lays it the same way on "what you have done", for the same reason, and on its one Plus call to action, a highlighter button on the ink panel. The sign-in and create-workspace pages (SignIn and SignUp artboards) repeat the website headline on their ink panel, "evidence" under the highlighter, with highlighter check marks on its three promises. **Emails** are the other exception: there the highlighter marks what the recipient must do or provide, chosen by their role (the evidence a candidate is asked for; the action a recruiter or hiring owner must take), one highlight group per email, always with an ink underline and `*asterisks*` in the plain-text version, never on a candidate's own claim quoted back to them, and none when nothing is required. **Simple mode** (owner decision, 5 Dec 2026, AIV-P1-263) is the last exception: on recruiter pages the highlighter may also mark the **top pick** and the **strongest candidate on a skill**, always with an ink outline and a word or icon ("Top pick", ★), never alone, and never the viewed candidate or anything else. Simple mode's **Match %** is the backed score (`ScoreWithUncertainty`'s solid part, whose "N of 100 backed by evidence · up to M if claims hold" stays its accessible name); a claim's level is striped and labelled "from the CV, not yet checked", and counts zero. Status colour always travels with an icon and a word, and every number says whether it was observed, borrowed as a baseline, or projected.

**The workspace accent** ([ADR-016](docs/adr/ADR-016-workspace-branding.md)) is the one colour that is not Credalent's: a workspace picks one of four accent tokens (`--accent-teal` "Deep teal", `--accent-ink` "Ink", `--accent-mulberry` "Mulberry", `--accent-amber` "Amber", with `--on-accent` on them), never a hex value. It appears only on the workspace's logo tile, its links and primary button on candidate-facing pages and in its emails, and the logo tile and the branded header's 4 px accent strip on the decision pack and its hiring-owner preview. It never colours scores, evidence, provenance, the highlighter, status or anything else in the recruiter app, and it never replaces the highlighter: cited evidence, and in emails what the recipient must do, stay marked with `--hl` only. "Powered by Credalent" stays in small type wherever a workspace's branding shows.

## Typography

| Role                   | Font                | Size / line · weight                                          |
| ---------------------- | ------------------- | ------------------------------------------------------------- |
| Page title (`h1`)      | Bricolage Grotesque | 28 / 36 · 700, letter-spacing −0.02em                         |
| Section heading (`h2`) | Bricolage Grotesque | 18 / 26 · 600, −0.01em                                        |
| Card title (`h3`)      | Hanken Grotesk      | 16 / 24 · 600 (15 / 22 in dense cards)                        |
| Body                   | Hanken Grotesk      | 14 / 20 · 400                                                 |
| Metadata, labels       | Hanken Grotesk      | 13 / 18 · 400 (labels 600). The smallest size in the product. |
| Evidence               | JetBrains Mono      | 13 / 18 · 400                                                 |

Numbers use `font-variant-numeric: tabular-nums`. No other sizes in the product UI; the marketing site, the candidate home, the sign-in and create-workspace pages (SignIn and SignUp artboards: ink panel headline, 32 / 40 page title, 16 / 24 lead, 20 px wordmark) and the candidate site's header wordmark (CHome artboard) may use display sizes (`clamp()` headlines in Bricolage 700) and the Landing artboard's reading sizes (15, 16, 17 and 20 px).

## Spacing, radius, controls

- Spacing scale (px): 4 · 8 · 12 · 16 · 24 · 32 · 48.
- Radius: 6 tags · 8 controls · 12 cards. Chips are pills (13 px radius at 26 px height).
- Controls: compact 36 · standard 40 (default) · touch 44 (any coarse pointer). Large buttons 48 (`size="large"`) on the website and the sign-in pages; their form fields are 44.
- Focus: 2 px ring in `--focus`, offset 2 px, on every control.
- Motion: 120 ms with `cubic-bezier(.16,1,.3,1)`, named properties only, off under reduced motion. The website's entrance and hero sequence may run longer, in 120 ms steps (every delay and duration a multiple of 120 ms), through `motion` in `features/marketing-home` and the candidate home hero (`marketing.css`) only; the server-rendered page is already in its final state. The hero card's pointer tilt is a spring (no fixed duration), mouse only and off under reduced motion.

## Colour tokens

Themes are set by `data-theme="light"` (default) or `data-theme="dark"` on the root.

| Token                                         | Light                                                                | Dark                                |
| --------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------- |
| `--bg`                                        | `#F6F4F1`                                                            | `#141118`                           |
| `--surface`                                   | `#FFFFFF`                                                            | `#1D1922`                           |
| `--surface-subtle`                            | `#EFECE8`                                                            | `#18141D`                           |
| `--surface-raised`                            | `#FFFFFF`                                                            | `#262130`                           |
| `--border`                                    | `#E4DFD9`                                                            | `#322C3B`                           |
| `--border-strong`                             | `#CFC8C0`                                                            | `#4A4355`                           |
| `--field-border`                              | `#8D868C`                                                            | `#726A7D`                           |
| `--text`                                      | `#1B1720`                                                            | `#F4F1F6`                           |
| `--text-2`                                    | `#55505A`                                                            | `#BDB5C6`                           |
| `--text-3`                                    | `#6A6470`                                                            | `#9A91A5`                           |
| `--action`                                    | `#1B1720`                                                            | `#F4F1F6`                           |
| `--action-hover`                              | `#3A3242`                                                            | `#FFFFFF`                           |
| `--on-action`                                 | `#FFFFFF`                                                            | `#1B1720`                           |
| `--brand` / `--brand-text`                    | `#1B1720`                                                            | `#F4F1F6`                           |
| `--brand-hover`                               | `#000000`                                                            | `#FFFFFF`                           |
| `--brand-subtle`                              | `#E9E5DF`                                                            | `#2C2636`                           |
| `--hl` (highlighter)                          | `#FFE873`                                                            | `#4D4208`                           |
| `--hl-text`                                   | `#1B1720`                                                            | `#FFF3B0`                           |
| `--focus`                                     | `#1B1720`                                                            | `#FFE873`                           |
| `--ok-bg` / `--ok-text` / `--ok-border`       | `#E8F3EA` / `#1F6B3A` / `#BFDCC5`                                    | `#14281B` / `#8FE0A8` / `#24502F`   |
| `--warn-bg` / `--warn-text` / `--warn-border` | `#FDEDE0` / `#9A3412` / `#F2C7A5`                                    | `#33200F` / `#FDBA8C` / `#6A3F1C`   |
| `--err-bg` / `--err-text` / `--err-border`    | `#FCE8E8` / `#A1161D` / `#F1BDBD`                                    | `#351717` / `#FCA5A5` / `#6E2A2A`   |
| `--info-bg` / `--info-text` / `--info-border` | `#E8EFFB` / `#1D4E9E` / `#BCD0F2`                                    | `#142440` / `#A9C8FF` / `#284A80`   |
| `--accent-teal` / `--accent-ink` (ADR-016)    | `#0B3D5C` / `#1B1720`                                                | `#8CC8EA` / `#F4F1F6`               |
| `--accent-mulberry` / `--accent-amber`        | `#7A2A5E` / `#8A4B08`                                                | `#E7A6D3` / `#F2B56B`               |
| `--on-accent`                                 | `#FFFFFF`                                                            | `#1B1720`                           |
| `--shadow-1`                                  | `0 1px 2px rgba(27,23,32,.05)`                                       | `none`                              |
| `--shadow-pop`                                | `0 16px 36px -12px rgba(27,23,32,.22), 0 3px 8px rgba(27,23,32,.06)` | `0 18px 44px -10px rgba(0,0,0,.65)` |

Form fields use `--field-border` (≥3:1, WCAG 1.4.11); every other border keeps `--border`/`--border-strong`. Owner decision, 18 Nov 2026.

Text selection uses the highlighter. The marketing site's, the candidate home's and the sign-in pages' dark "ink" panels are drawn `#1B1720` in the artboards and built with the dark theme's tokens (`data-theme="dark"`, `--surface` `#1D1922`, `--text` `#F4F1F6`), so they stay dark in either theme.

## Domain components (all in `@credalent/ui`)

| Component                | Rule                                                                                                                                                                                                                                                           |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status chip**          | Subtle ground with its own text and border token, plus an icon and a word: Supported (ok), Needs validation (warn), Contradiction (err), Informational (info).                                                                                                 |
| **Button**               | 40 px. **One primary per view.** Variants: primary (ink), secondary (outlined), ghost, disabled ("Unavailable").                                                                                                                                               |
| **Value-basis marker**   | Every metric carries one: Observed (solid square), Baseline (outlined square), Projection (dashed square), Not yet available (rule).                                                                                                                           |
| **Provenance tag**       | Icon and word, never colour alone: Confirmed by a second source · Sent by the candidate · Interviewer's word · Claim, not yet shown in work · Sources disagree · To check in interview.                                                                        |
| **Level meter**          | Five segments in neutral ink and the words "N of 5": the level a job needs, never read as a grade.                                                                                                                                                             |
| **Strength meter**       | Three segments in neutral ink, so it is not read as pass or fail: Strong · Medium · Supporting · Claim only.                                                                                                                                                   |
| **Score bar**            | Solid fill for the backed score, hatched segment for the range still resting on claims, with the caption "62 of 100 backed by evidence · up to 78 if claims hold in interview"; in a table cell, "62 of 100" and "up to 78 if claims hold".                    |
| **Evidence highlight**   | `<mark>` in `--hl` on the exact text the assessment cites (in an email: what the recipient must do; in Simple mode also the top pick and the strongest per skill, with a word or ★), plus an ink underline or outline so it reads without colour (WCAG 1.4.1). |
| **Competency row**       | Name, weight and type ("Weight 20% · mandatory"), strength, provenance, source count link.                                                                                                                                                                     |
| **Preview-confirm card** | Assistant and bulk actions: title "Preview: …", current versus proposed state, consequence text, Confirm / Edit / Cancel, and "Nothing changes until you confirm."                                                                                             |

## Screen layout

- Recruiter app: left sidebar (My desk, Inbox, Jobs, Candidates, Talent pool, Interviews, Decision packs, Value dashboard; counts as badges), top bar with search, "Synthetic demo data" label, "Ask Credalent" and the account menu; the assistant opens as a side drawer.
- Job pages share a stage strip of seven: Job and scoring guide → Bring in candidates → Evidence → Ranking → Calibrate → Interviews → Decision. The current stage carries its number, a done one its tick. Each is drawn as one line, a short label with its count ("Scoring guide", "Candidates · 11", "Evidence · 10 assessed"), and its state is in its accessible name (AIV-P1-255).
- Pages are fluid: max-width container, menus stack and wide tables scroll inside their box at phone width.

## Voice

Plain, specific, honest about uncertainty. Say what a number rests on ("7 of 9", "4 decisions"). Never "verified" without a second source. Never "rejected"; say "not taken forward". Use the real counts the screen has.

One name per thing: **job** (never "role" for a job; "role" is a member's workspace role), **hiring owner** (never "hiring manager"), **industry pack** (never "domain pack"), **scoring guide** (never "rubric" on screen), **evidence score** (never "backed score" on screen). A person is an **applicant** until they have an account or are scored, and a **candidate** after. A load failure always reads "We could not load {thing}. Try again." Progress text ends with an ellipsis character ("Loading…", "Saving…"). No semicolons in copy: use a full stop or a comma, as the design canvas does. No year or promise the product cannot back. `packages/i18n/test/copy.test.ts` enforces these on the message catalogue.
