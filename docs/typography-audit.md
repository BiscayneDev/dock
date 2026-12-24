# Dock desktop typography audit

Review base `fc41f25add8d985af694f74056d3fe3b37ccc67e` · branch `codex/dock-typography` · local only

## What changed

The same task used to move from Instrument Serif in Today to a Georgia fallback in a project panel, platform fonts in Weekly tracker and a different serif on the offline Mac. The original Linux captures include Liberation Serif and Cormorant Garamond. The landing page and offline setup also used different title sizes. Small metadata was often harder to read than the content it qualified.

- Next, local Dock and the two isolated first-party documents now consume `desktop/typography.css`. It declares one pair of local variable faces. The legacy filenames end in .woff, but the actual binaries start with wOF2. The unrelated, unreferenced files under `app/fonts` contain HTML and must not be used. No network font loader or additional font license is needed.
- `app/globals.css` maps legacy utility sizes to the desktop scale. `desktop/workstation.css` controls the conversation, composer, rail and panel. Page modules use the same semantic sizes for the title, section, working draft and review surfaces. The marketing hero has more room than a workspace title. Numbers use tabular figures in tables, while code, keyboard hints and identifiers can use Geist Mono.
- `lib/embedded-typography.ts` loads only three fixed files. Both `/home` and `/tinker` have those assets in their production traces. The Home tracker and outer canvas accept data fonts without external font access. Home still uses a sandbox without same-origin access. Stored templates, approved hashes, user documents, standalone tools, external pages and sandboxed preview content retain their authored typography. No markup from a saved board becomes the Home document.
- Web and the hosted Mac workspace use the same Next components. The offline local renderer uses its own DOM and bridge with the same assets and workstation rules. Native toolbar buttons and the location label share AppKit's medium control font. System menus, dialogs and SwiftTerm retain platform UI and terminal metrics.

| Role | Size / leading | Weight |
| --- | --- | --- |
| Intro display | 42–60px / 1.06, landing hero up to 78px | 570 |
| Workspace title | 36px / 1.14 | 590 |
| Section / context | 24px / 1.24 | 590 |
| Subheading | 18px / 1.35 | 600 |
| Answer, draft, notes | 16px / 1.65 | 400 |
| Thread title | 15px / 1.5 | 500 |
| Body / control | 14px / 1.5 or 1.4 | 400 / 500 |
| Metadata / caption | 13px / 12px, caption leading 1.4 | caption 550 |
| Code | 14px / 1.55 | 400 |

## Route ledger

There are 36 Next page files. Fifteen render distinct surfaces, 21 redirect. Tinker also serves an HTML document through a route handler. The public site and signed-in app live in the same project. The table distinguishes rendered states from remaining source review. Paths correspond to `app/<route>/page.tsx` unless otherwise indicated. Local desktop Chromium ran at 1440 × 900 with intercepted APIs and synthetic server props in a disposable copy. No real auth, delivery, purchases or inference. Fixture responses include empty results and intentional service errors. A populated or privileged variant is not implied by a route capture.

| Entry | Desktop render and action | Limits or secondary paths |
| --- | --- | --- |
| / | Public hero, CTA and navigation | #example, #connections, disclosure rows and signed-in CTA to /work reviewed in source |
| /login | Email, denied state and six code boxes after a local fake OTP response | next, invite, redemption, verification and redirect rules reviewed only |
| /onboarding | Welcome and mode=venture question | Company steps, rule editing, completion and retry reviewed in CompanyWelcome and onboarding page |
| /home | Today, waiting/running/completed/failed rows, weekly iframe, open crew brief from tracker | Tracker revision and existing brief read paths reviewed. No board writes |
| /assistant | Start, history, project thread, answer, Markdown memo/table, working draft, approval, missing conversation, result, command palette, explore, create=artifact and missingBuild | id, q, prefill, canvas=1 and build select context. Loader, history, attachments, tools and inline previews reviewed. Mock stream and stale approval only |
| /inbox | Empty, pending load, service error, all, needs-you, running, done and unresolved d deep link | Saved preview, revision, full-screen HTML and live decision variants reviewed via source and route tests |
| /work | Swarms, Board and Projects including Studio | missions aliases board. venture, brief and review select existing objects. No live run, repository picker or saved report |
| /projects/[name] | Synthetic Partner pipeline detail | Name resolution and unavailable repository reviewed in source |
| /agents | Synthetic specialist roster | Edit dialog, policy and privilege-specific actions reviewed in source |
| /knowledge | Library, connections, Beacon, curation and github/skill/domain/data_access filters. GitHub error entry | flags and proposals alias curation. Active/stale/superseded, document viewer, sources and review actions reviewed in source |
| /artifacts | Tinker listing with a fictional item | page pagination, opening saved work and empty list reviewed in source |
| /settings | Connections, automation, billing, workspace and GitHub connection dialog | costs/treasury, schedules, devices/invites aliases. connect, provider callback and reason flags. Missing services simulated, no connections changed |
| /connect/dinghy | Connection prompt | state and actual pairing reviewed only |
| /s/[token] | Fictional public receipt | No real token, specialist trace or shared data |
| /tinker/connect | Agency link start | Approve, paste, connected and expired states reviewed in source |
| /tinker | Canvas and controls from route.ts and canvas.html | Access probe, editor, reader, pairs, history, chat and publication states reviewed in source. No generated content executed by this audit |
| Missing route / fatal error | Custom 404 rendered. Global error fallback inspected | Fatal fallback captured during baseline fixture failures only |

The redirects below were inspected in source. They reuse destination UI. None has independent typography.

| From | Destination |
| --- | --- |
| /activity, /alerts | /inbox?filter=done, /inbox?filter=needs-you respectively |
| /agents/skills, /skills | /knowledge?type=skill |
| /calendar, /company, /dashboard | /work |
| /chat | /assistant with encoded id if supplied |
| /conversations, /messages | /assistant |
| /costs, /treasury | /settings?tab=billing |
| /docs, /memory | /knowledge |
| /intel | /knowledge?type=domain |
| /projects | /work?tab=projects |
| /schedules | /settings?tab=automation |
| /setup | /onboarding |
| /shipwright | /settings |
| /tasks, /work/missions | /work?tab=board |

The additional handler `/tinker/open?build=…` resolves a workspace-bound conversation or returns to /assistant?missingBuild=1. The other Tinker actions are data endpoints. /agents.md and /llms.txt are text. Shared overlay sources include components/CommandPalette, Sidebar, artifacts/ArtifactReview, artifacts/InlineHtmlPreview, settings/ConnectionRow and dialogs in Agents, Chief, Home and Tinker. There are no separate route-specific loading or error page files. Component state controls those variants.

## Mac coverage

- Hosted workspace in desktop/main.swift opens Home normally. Back, Reload, location, On this Mac and Power your crew surround the site. The injected script adds a local routing link to an open Home brief. No privileged message handler goes into the hosted document. Compared the same Chief thread before and after that script and exercised the Home-only link insertion. This was Chromium simulation.
- Local renderer captures cover Welcome, Guide, project source chooser, manual add, workspace import chooser, local project brief, Chief conversation, editable goal, Notes, Commands, receipt, Settings, project comparison, Edit context, crew review, Power and Setup. Renderer actions use synthetic data. The separate 1160 × 760 offline exercise checks interrupted state, saving, returning from a fictional terminal, allowed navigation payloads and a second launch.
- Source-only checks include project folder and repository selection, linking, delete confirmation, empty model picker, model benchmark results, tool/provider errors, crew progress, stop, retry, export and reveal. No OS file panels or tools were invoked. Menu and lifecycle code remains in desktop/main.swift. Window shortcuts are ⌘0 local projects, ⌘1 Home, ⌘2 Inbox, ⌘3 local Chief, ⌘4 workspace and ⇧⌘K Power.
- On an authorized Mac run npm run desktop:test and npm run desktop:build, then the isolated desktop/test/offline.py harness. Also inspect a clean normal launch, toolbar truncation, keyboard focus, actual sign-in and intended route in an authorized test workspace, switching with drafts, quit/reopen, sign-out, offline availability and a disposable terminal. Neither Swift syntax checks nor the Linux renderer prove WKWebView, native fonts or SwiftTerm behavior.

## Regression gates

Use node --test test/typography.test.mjs, npm run desktop:test and bash desktop/test/renderer.sh from the repository root. The tests check WOFF2 signatures, embedded bytes, sandbox restrictions, duplicate declarations, shared type roles and actual font loading in the offline renderer. Production checks use node scripts/agency/build.mjs, next build and tsc --noEmit --incremental false. Verify both .nft.json manifests include the three assets. Compare rendered headings, answer/table, editor and stale approval using the same fictional project. Recheck the actual font and line height, rather than relying on screenshots alone.

Review next on macOS at normal and enlarged type, then exercise populated Knowledge and Inbox previews with long multilingual text. The bundled fonts can still fall back for unsupported glyphs. No release, migration, permission change or experimental activation accompanies this patch. Revert the review commit as a unit to undo it.

## Results on this branch

- 51 paired captures, plus 18 more desktop states on the new version. Across the paired set, 404 occurrences of text smaller than 12px became zero. The scan counts top-level elements with layout boxes and direct nonblank text, including repeated navigation and offscreen elements. It excludes iframe descendants, pseudo-elements, placeholders and text baked into images. No measured document exceeded the 1440px viewport horizontally. These checks cannot detect every internal truncation or prove accessibility.
- Chromium reported Geist for all 66 nonempty heading or answer font probes. Three probes had no sample. The separate weekly iframe check loaded the face and measured its title at 36px. The two Chief captures using the web app with and without the hosted Mac user script produced identical JPEG bytes. Offline Chief matched all four sampled type roles, including their computed line heights.
- Fixture steps included the public page, intercepted email-code request, Home to Weekly to brief dialog, local routing link insertion, ⌘K, thread to working draft, proposal payload and two-click stale approval recovery. The browser blocked external requests. Fixture server loaders and fake responses are outside the shipping tree.
- Production Next build and standalone TypeScript passed. Six existing dynamic file tracing warnings came from the skills routes, plus the Edge runtime deprecation. ESLint passed on changed TS, TSX and MJS files.
- Node 24 ran all 13 desktop and three type tests successfully. The wider Node 26.15.1 run included 200 tests covering desktop, typography, Home, Chief, Inbox, artifacts, approvals, Tinker, Beacon, Knowledge, Pinpoint and CI regression cases. 198 passed. Two optional sandbox probes for HTML buttons and tracker edits were skipped with CHROME_BIN unset. The artifact route test failed to resolve an existing extensionless import of lib/factory/pilot in plain Node. A temporary Node registerHooks resolver retried missing local paths with .ts appended. No test expectations, production imports or pilot settings changed.
- The offline Linux renderer passed two launches and five negative controls. Both original and instrumented Swift parsed and offline instrumentation anchors passed. Native build, Apple text rendering, real sign-in, terminal session and deployment were not tested.

### Compact desktop release check

At 1099px the table had grown to 16px and the status label had shrunk to 11px. The shared reading roles now start at 890px, independent of the 1100px panel breakpoint. The Inbox prose summary now respects its requested sans face. Resizing from an open two-pane conversation folds the local notebook so it cannot obscure Send. A user can still open the notebook explicitly.

The Chromium preflight measured 40 states at 890, 1099, 1100 and 1160 CSS pixels plus a 1160px text-spacing override. All 65 tested controls were enabled, focusable and hit-testable after scrolling. Long approval summaries scroll within their own region. Hosted simulation reserves 46px for the toolbar. The offline Mac harness additionally measures actual WK viewport sizes, font loading against fallback metrics, content width and button hit testing in the local app and an isolated hosted fixture.
