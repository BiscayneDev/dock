# Chief working copies and public research

Local review only. No migration, feature activation or change to the approval path.

## Founder workflow

1. In hosted Chief, type a Home prompt or a message in your own conversation. Reload. Look for the device label. Unsent text stays in this browser profile.
2. Ask for a reply to Fir. Open Edit draft, change the reply, close and reopen it after a reload. The Station copy belongs to the saved message and its original text fingerprint. Discard edits affects that copy only. The composer, the original answer and saved HTML versions remain separate.
3. If delivery is unclear, check the conversation. A canonical user row with the expected request key acknowledges only that send. A missing response does not prove the reply finished. Recovery never sends on reload. An explicit retry of an unresolved text request uses its original key. File names and bytes are excluded from draft storage. Reattach files deliberately.
4. For public research, compare the excerpts and their dates. The Sources section identifies search snippets and missing coverage. An exact link says where text came from. It cannot establish a claim's truth. Follow the original source before acting.

## Boundaries

- Browser local storage keys include the hosted mode, authenticated viewer, workspace, project, conversation, agent and copy kind. Owned thread detail must match the viewer. Home has its own key. Local Mac project storage and the two-minute Explore handoff are separate. No device sync. This is application isolation in plaintext browser storage. Anyone with access to the browser profile or same-origin scripts could inspect it. Clearing site data removes recovery.
- Revision checks catch stale edits in another tab. Local storage offers no atomic multi-tab transaction. Storage failures display a warning. Lost acknowledgement of conversation creation can leave an empty conversation. Check history before starting another. Turn keys do not make conversation creation or external billing exactly once.
- SourceRecords adapts Dinghy 74040da0aa30c89da41574b3336a0651183f0ec5 for Dock's existing public web_search tool only. It captures observed hits in the executing turn. Up to 1,000 characters per shown snippet and a 4,000-character result envelope bound selection. At most six cited hits with up to 500 characters each survive in assistant metadata. No page fetch, query log, private connector transcript or new service. Publication date is unknown unless supplied. Checked time is the search observation time.
- The answer binding checks turn, answer, scope and content on hydration. It detects mismatches, and is not a cryptographic signature. Balanced URLs and exact excerpts are checked against observed values. Missing or invented references cannot acquire a verified badge. Beacon treats matched links alone as unknown.
- Existing hosted UI only. Physical AppKit, WKWebView persistence, real authentication, real provider behavior, private data and cross-device recovery were outside the fixture.

## Reproduce on an isolated machine

Use the locked dependencies, Node 24, disposable PostgreSQL, PostgREST and Chromium. Run the agency build and the normal production build in the original checkout. For the browser fixture only, use a disposable sibling Next directory with the same dependencies, components, lib, public, desktop, package.json, tsconfig.json, postcss.config.mjs and app/{assistant,globals.css,layout.tsx}. Omit middleware, API routes and environment files in that directory. Use fixture.invalid public Supabase settings. Build that limited UI separately with type checking disabled in the scratch directory only. Serve on 127.0.0.1 port 3457. Never expose that server.

```sh
node --test test/{chief-sources,device-draft,beacon-quality}.test.mjs test/pinpoint-citations.mjs
# Set POSTGREST_BIN and CHROME_PATH to the local executables
node --test scripts/builder-adapter/chief-sources.test.mjs
DOCK_CHIEF_BROWSER=1 node --test --test-concurrency=1 scripts/builder-adapter/{chief-browser,chief-home}.test.mjs
```

The desktop tests intercept network requests, run real route handlers with fictional identity, disposable database and scripted tool/model responses, and assert stored state. At 890, 1099, 1100 and 1440 CSS pixels, inspect the draft controls, source links, table and excerpts. Test both before-write and after-write response loss. Expect one accepted turn, a distinct newer unsent draft and zero new worker runs. An invented link stays inert. The contradictory price and timeout language is scripted. The tests grade source binding and recovery, not autonomous reasoning.

Rollback by reverting this change. Old clients ignore the new metadata. Browser copies remain until removed locally.

## Release review follow-up

The first review exposed early Home input before authentication resolved and an invented citation hidden by a later valid reference. Both failed targeted tests against the reviewed version. Additional controls cover the following cases.

- Home mounts after identity and renders its editor only for the hydrated project and agent. Switching hides the previous composer in the same render. A late creation response cannot hand off text after a change of scope. The original submitted revision is the sole candidate for removal, including when later edits end on identical text.
- In an existing thread, the editor waits for both the viewer and the validated conversation. The desktop test holds each response independently and also exercises shared-member reads.
- Delivery uncertainty keeps a text send tied to its original retry key. Dismiss warns that a new submission could duplicate work. After a lost attachment request, only a confirmed new draft is available. Check history first. Cancelling leaves newer text intact.
- The source binder checks all recognized Markdown references to each observed URL. Conflicting IDs or a fabricated quote on a repeated URL prevent linking it, in either order and even for adjacent labels. Inline rendering also checks the stored source ID or literal excerpt. This conservative rule can leave a valid occurrence unlinked when another occurrence is invalid.
