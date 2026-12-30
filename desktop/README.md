# Dock for macOS

## One workspace, two data boundaries

A regular launch opens the same `/home` as the browser, including its sign-in flow. **Ask Chief** opens `/assistant`. Both use the same sidebar, conversation history, project picker, work surface, Inbox, approvals and spend controls. The Mac toolbar adds Back, Reload, the current host, **On this Mac** and **Power your crew**. The local rail’s Home, Inbox and Work actions open those same signed-in pages without attaching local context. The Window menu retains Home (⌘1) and Inbox (⌘2). These commands navigate to a destination and may replace the current page.

**On this Mac** (⌘0) parks the hosted view and reveals local projects. **Local Chief** (⌘3) opens the current local project's conversation when available. The composer starts with Ollama. Choose Codex or Claude Code to open the installed interactive tool using your own provider account. Only the entered draft is passed after you select a trusted folder; notes, paths, conversation history and credentials are not sent by Dock. The draft remains available and Dock reports the terminal opening, not a completed run. Provider usage and permissions apply; terminal output is not automatically imported. **Workspace** (⌘4) restores the parked view, including its current conversation and unsent text while that page remains alive. With no parked page it opens Home. Use `open -na Dock --args --local` to start without a hosted connection. A subsequent regular launch opens Home again. When the hosted site cannot load, the native toolbar and ⌘0 remain available.

The isolated file view owns the native message handler. It has one conversation per local project. Commands (⌘K) lists local actions, ⌘J focuses local Chief and ⌘F finds messages. **Use in brief** edits a local goal, **Add to notes** saves locally. A linked snapshot has a Work link to the signed-in project. Switching modes passes no notes, prompts, paths or session tokens. **Import from workspace** explicitly lists projects. Selecting one copies its name and goal. Local snapshots are never automatically synchronized or reassigned to another signed-in account.

The web app imports `desktop/workstation.css` at desktop widths. The Mac bundle loads that file and the same Geist font files and sail directly. Next uses the React controls in `components/WorkspaceChrome.ts`. The desktop build renders the same controls to static markup with React DOM. Only fixed labels and icons are compiled. Data and actions stay in each view. A local-only user can work without loading any remote JS. See [offline tests](test/OFFLINE.md).

## Power your crew

Open **Power your crew** from the Mac toolbar, press ⇧⌘K, or choose **Auto route on this Mac** on a Home brief. The local screen reads the current project label and the visible draft when invoked from Home. Closing setup returns you to your original screen.

- Dock reads the chip, memory, available disk and local Ollama model inventory. It reserves space for macOS and model context before ranking candidates. **Test models** tries up to four fitting models sequentially with a fictional prioritization task. It scores correct prioritization, recognition of the issue and brevity, breaking ties by elapsed time including startup. This is a short sample, not a general capability benchmark. Results and model choice are stored with the local workspace.
- **Automatic** uses local rules to recommend local inference for drafts, Claude Code for code review, Codex for building and Dock Cloud for recurring tasks. You can override it per task. Requests explicitly marked offline stay local. Local generation receives only the task box. Local crew briefs still use their existing project snapshots.
- Launching a coding tool prompts for a trusted project folder. Dock hosts the unmodified interactive CLI in a separate window via SwiftTerm. The tool handles login, billing, permissions and project access. Routed Claude tasks begin in plan mode and Codex tasks in a read-only sandbox. These sessions are independent of hosted runs and do not create Inbox decisions. Close the terminal to end the session. To install a missing tool use its official setup page, then refresh. Recheck sign-in after changing accounts.
- Dock Cloud requires a signed-in workspace. Review creates a proposed brief and does not start a paid job or a schedule. No route silently retries on another provider.
- Before redistributing, review [Anthropic’s commercial terms for Claude Code](https://code.claude.com/docs/en/legal-and-compliance) and [OpenAI’s ChatGPT plan integration requirements](https://developers.openai.com/siwc/token-sharing-open-source). This build launches locally installed clients, with no OAuth proxy or credential import.

## Hosted weekly review

Sign in and choose **Work → Projects**. Choose two to four workspace projects or connected GitHub repositories. **Review brief** saves a proposal using the project goals or repository metadata and up to two recent commit subjects. Commit counts cover the default branch over seven days, capped at 30. If history is unavailable the snapshot uses repository metadata alone. Check the snapshot before approval. **Approve & run** starts four cloud specialists with a shared $0.60 budget. Chief synthesis is metered separately. Return to the review via its URL or find the brief under Swarms. The signed-in workspace reopens on launch. **On this Mac** returns to local projects.

## Start with existing work locally

1. Choose **On this Mac**, then **Add projects**. Choose several folders at once, enter a project by name or open your Dock workspace.
2. Local imports read a bounded README.md preview and the package.json description. Review the context before running. Reselect a folder to refresh the README preview. Files are never modified. This is a snapshot, with no background indexing.
3. For online projects, sign in and use **On this Mac → Add projects → Import from workspace**. Choose an existing project to copy its name and goal locally. **Propose in Dock** sends only the project ID and entered goal to the existing compose endpoint after confirmation. Review and approve the resulting brief in Dock. Hosted work uses its normal billing and permissions.
4. **Weekly review** compares two to six projects using abbreviated descriptions and goals. This is a separate snapshot. Start a new review to update the selection.
5. Review the brief. Choose all four specialists if the task only needs a smaller team by default. Local runs use Ollama on this Mac, with no external tools. They produce advice and drafts. They do not change online data or create paid runs. Verify claims before acting.

Local notes, summaries, project paths, imported excerpts, messages and run receipts are stored as plain JSON in ~/Library/Application Support/Dock Desktop/workspace.json. Back up this file before changing computers. Local workspace data is separate from the signed-in account. Signing out does not remove local snapshots. Removing a local project does not delete the folder or remote project. Previously generated weekly reviews retain their snapshots.

## Updates and build identity

Choose **Dock → Check for Updates…** in the macOS menu bar. It makes one explicit, unauthenticated request to this repository's public GitHub latest-release API. No account, project, prompt, token, or installed revision is sent. Latest-release metadata is not proof of code authenticity: only exact stable tags named `dock-macos-vMAJOR.MINOR.PATCH` and matching canonical release-notes URLs are recognized. The result distinguishes a newer published Mac release, no newer published Mac release, no recognized release, and a failed check. The app never downloads an archive, installs, restarts or disables macOS security. Signing and update distribution are not configured yet.

**Dock → About Dock** displays the bundled version/build, source revision, clean/modified/unverified source state and UTC build time. Increment both version and build on every official Mac release; development builds are additionally distinguished by source revision and build time. A dirty or unverified checkout is not an exact source build. A regular build remains ad-hoc signed for local testing, never a public installer.

Before enabling seamless updates, establish a Developer ID identity, hardened runtime, notarization/stapling and verification on a clean Mac. Use the maintained Sparkle 2 updater with its signed update archive and a controlled HTTPS appcast after the signing lane is authorized and tested. Sign update archives with Sparkle's EdDSA key, keep signing keys outside the repo, and test tampered archives, rollback prevention, interruption, old-to-new migration and preservation of Dock's existing user data and hosted session. See [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) and [Sparkle documentation](https://sparkle-project.org/documentation/). Until that lane exists, the button is a release-notes checker, not a self-updater.

## Development

Use an Apple Silicon Mac with macOS 14+, Xcode Command Line Tools with Swift 6, network access for the first pinned SwiftTerm build and Node 24+. From the existing Dock checkout with dependencies installed, run:

```sh
npm run desktop:test
npm run desktop:build
open build/Dock.app
```

The bundle step uses Node 24, TypeScript, React, React DOM and Lucide from the locked repository dependencies. Run `npm ci` before building a clean checkout.

The default workspace is https://dock-harness.vercel.app/home. To use the local web checkout, run the existing Next server, then launch with:

```sh
DOCK_WORKSPACE_URL=http://localhost:3000/work build/Dock.app/Contents/MacOS/DockDesktop
```

For an opt-in live regression with a running Ollama chat model that supports structured output, run bash desktop/test/live.sh. A test host uses isolated storage and opens the bundled UI. It creates three example projects, reviews a brief, runs four specialist requests followed by a Chief request, and verifies the stored receipt and project labels. No hosted calls are required. The test saves a screenshot under build. The production binary excludes the test code.

Builds use ad-hoc local signing. A public release requires Developer ID signing and notarization. The generated zip omits cloud filesystem metadata. The app does not include secrets or a copy of the hosted database.

Run `bash desktop/test/live.sh power` for the local synthetic model test and setup snapshot.
