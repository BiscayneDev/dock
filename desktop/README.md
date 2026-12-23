# Dock for macOS

The Mac app is built inside the Dock checkout. The welcome guide and artwork are shared with the Next.js onboarding route. The desktop app bundles Dock’s specialist roster, brief composer, dependency graph, wave scheduler and synthesis helpers from lib. The native host adds folder selection, local inference and persistent storage. It also opens the full signed-in Dock app in a separate web view.

## Home

The signed-in app opens Home on launch. Press ⌘1 to return from another view. Local projects remains available offline. The latest weekly tracker supplies the action list. Start work on any connected project by choosing **Brief crew**, reviewing the assignments and budget, and approving the proposal. Opening Home never starts a run.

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

Use an Apple Silicon Mac with macOS 14+, Xcode Command Line Tools and Node 24+. From the existing Dock checkout with dependencies installed, run:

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
