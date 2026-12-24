# Dock for macOS

The Mac app is built inside the Dock checkout. The welcome guide and artwork are shared with the Next.js onboarding route. The desktop app bundles Dock’s specialist roster, brief composer, dependency graph, wave scheduler and synthesis helpers from lib. The native host adds folder selection, local inference and persistent storage. It also opens the full signed-in Dock app in a separate web view.

## Home

The signed-in app opens Home on launch. Press ⌘1 to return from another view. Local projects remains available offline. The latest weekly tracker supplies the action list. Start work on any connected project by choosing **Brief crew**, reviewing the assignments and budget, and approving the proposal. Opening Home never starts a run.

## Power your crew

Open **Power your crew** from the Mac toolbar, press ⇧⌘K, or choose **Auto route on this Mac** on a Home brief. The local screen reads the current project label and the visible draft when invoked from Home. Closing setup returns you to your original screen.

- Dock reads the chip, memory, available disk and local Ollama model inventory. It reserves space for macOS and model context before ranking candidates. **Test models** tries up to four fitting models sequentially with a fictional prioritization task. It scores correct prioritization, recognition of the issue and brevity, breaking ties by elapsed time including startup. This is a short sample, not a general capability benchmark. Results and model choice are stored with the local workspace.
- **Automatic** uses local rules to recommend local inference for drafts, Claude Code for code review, Codex for building and Dock Cloud for recurring tasks. You can override it per task. Requests explicitly marked offline stay local. Local generation receives only the task box. Local crew briefs still use their existing project snapshots.
- Launching a coding tool prompts for a trusted project folder. Dock hosts the unmodified interactive CLI in a separate window via SwiftTerm. The tool handles login, billing, permissions and project access. Routed Claude tasks begin in plan mode and Codex tasks in a read-only sandbox. These sessions are independent of hosted runs and do not create Inbox decisions. Close the terminal to end the session. To install a missing tool use its official setup page, then refresh. Recheck sign-in after changing accounts.
- Dock Cloud requires a signed-in workspace. Review creates a proposed brief and does not start a paid job or a schedule. No route silently retries on another provider.
- Before redistributing, review [Anthropic’s commercial terms for Claude Code](https://code.claude.com/docs/en/legal-and-compliance) and [OpenAI’s ChatGPT plan integration requirements](https://developers.openai.com/siwc/token-sharing-open-source). This build launches locally installed clients, with no OAuth proxy or credential import.

## Hosted weekly review

Choose **Sign in to Dock**, then **Work → Projects**. Choose two to four workspace projects or connected GitHub repositories. **Review brief** saves a proposal using the project goals or repository metadata and up to two recent commit subjects. Commit counts cover the default branch over seven days, capped at 30. If history is unavailable the snapshot uses repository metadata alone. Check the snapshot before approval. **Approve & run** starts four cloud specialists with a shared $0.60 budget. Chief synthesis is metered separately. Return to the review via its URL or find the brief under Swarms. The signed-in workspace reopens on launch. **Local projects** returns to the offline interface.

## Start with existing work locally

1. Choose **Open a project** to skip the short guide. Choose several folders at once, enter a project by name or open your Dock workspace.
2. Local imports read a bounded README.md preview and the package.json description. Review the context before running. Reselect a folder to refresh the README preview. Files are never modified. This is a snapshot, with no background indexing.
3. For online projects, sign in and use **Local projects**. Choose an existing project to copy its name and goal locally. **Propose in Dock** sends only the project ID and entered goal to the existing compose endpoint after confirmation. Review and approve the resulting brief in Dock. Hosted work uses its normal billing and permissions.
4. **Weekly review** compares two to six projects using abbreviated descriptions and goals. This is a separate snapshot. Start a new review to update the selection.
5. Review the brief. Choose all four specialists if the task only needs a smaller team by default. Local runs use Ollama on this Mac, with no external tools. They produce advice and drafts. They do not change online data or create paid runs. Verify claims before acting.

Local notes, summaries, project paths, imported excerpts, messages and run receipts are stored as plain JSON in ~/Library/Application Support/Dock Desktop/workspace.json. Back up this file before changing computers. Local workspace data is separate from the signed-in account. Signing out does not remove local snapshots. Removing a local project does not delete the folder or remote project. Previously generated weekly reviews retain their snapshots.

## Development

Use an Apple Silicon Mac with macOS 14+, Xcode Command Line Tools with Swift 6, network access for the first pinned SwiftTerm build and Node 24+. From the existing Dock checkout with dependencies installed, run:

```sh
npm run desktop:test
npm run desktop:build
open build/Dock.app
```

The source archive includes the desktop build inputs and changed web files. To build the standalone Mac binary from the archive without installing the full web dependencies, install TypeScript 5 in the parent directory of the extracted Dock folder. To integrate all changes in another checkout, use the accompanying Git patch against 226282f. The full Next.js workspace requires its usual signed-in server and Supabase configuration.

The default workspace is https://dock-harness.vercel.app/home. To use the local web checkout, run the existing Next server, then launch with:

```sh
DOCK_WORKSPACE_URL=http://localhost:3000/work build/Dock.app/Contents/MacOS/DockDesktop
```

For an opt-in live regression with a running Ollama chat model that supports structured output, run bash desktop/test/live.sh. A test host uses isolated storage and opens the bundled UI. It creates three example projects, reviews a brief, runs four specialist requests followed by a Chief request, and verifies the stored receipt and project labels. No hosted calls are required. The test saves a screenshot under build. The production binary excludes the test code.

Builds use ad-hoc local signing. A public release requires Developer ID signing and notarization. The generated zip omits cloud filesystem metadata. The app does not include secrets or a copy of the hosted database.

Run `bash desktop/test/live.sh power` for the local synthetic model test and setup snapshot.
