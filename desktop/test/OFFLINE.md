# Dock Mac smoke without inference

## Reviewed product

This harness validates the shared workspace and the isolated local renderer. On an isolated Linux test host with dependencies installed, run `bash desktop/test/renderer.sh` from the repository root. It uses the bundled local page, Chromium with its sandbox disabled for this fixture, a synthetic bridge and empty pages for the terminal. A separate composer fixture also tests cancellation, missing-provider setup, mismatched acknowledgments, duplicate pending clicks, offline intent and control visibility at four desktop widths. Only local file requests are allowed on the renderer page. Set DOCK_FIXTURE_SHOT to an unused PNG path to capture the route before the switch. This check skips AppKit, WKWebView, SwiftTerm and the system folder chooser.

## Run locally on a test Mac

Use a fresh checkout on Apple Silicon, macOS 14 or later, with an interactive WindowServer session, Python 3, Node 24 and Xcode command line tools. From the repository root run the following.

```sh
test "$(uname -m)" = arm64
xcrun swiftc --version
npm ci --ignore-scripts --no-audit --no-fund
npm run desktop:test
npm run desktop:build
lipo build/Dock.app/Contents/MacOS/DockDesktop -verify_arch arm64
python3 -B desktop/test/offline.py
```

Use a clean build directory because the existing builder replaces its own previous app. Its existing ad hoc signature and verification are local build steps. No distribution signing, notarization or upload of the app is involved. Do not substitute live.sh, which expects a working model.

## What passes

1. The real desktop bundle builds with SwiftPM and needs access to the locked SwiftTerm dependencies or a populated cache. The smoke compiles a temporary instrumented copy of main.swift with OllamaBridge.swift, Power.swift and Updates.swift and loads the actual built resources in AppKit and WKWebView. Source anchors must match or preparation fails. The installed app and source files are untouched.
2. An isolated fictional Kestrel Paper workspace starts in the interrupted state. The local page must show the interruption, open the older receipt, close it and save recovery exactly once. Kestrel is the second project. Open its saved Chief answer, edit and cancel without a write, then edit again and replace its goal. Expect three saves for interruption recovery, project selection and explicit replacement. Plover Studio must remain unchanged. The bridge returns an empty model catalog. The routing sheet gets a fictional inventory and provider statuses. Verify local routing, signed-out Claude setup and the Codex read-only notice. One explicitly armed Power request with the exact edited brief and one explicitly armed Chief composer handoff with only its original draft open and close temporary empty AppKit windows. Both return a terminal-open acknowledgment, not a result. The bridge checks that the original project, goal, draft and transcript survive. Any unexpected action, including generation, terminates the test. No real provider, directory chooser, PTY or CLI is involved. No model connection is opened.
3. The test invokes the actual Dock → Check for Updates menu item and verifies the local build cannot install an update. It dismisses the actual native alert through a fixture and confirms the page is unchanged. No release service, download or installation occurs. Separate compiled Swift fixtures test required trust settings, fixed feed, invalid keys/bundle and Developer ID rejection of a configured ad-hoc app. The hosted Mac CI also compiles and links the pinned Sparkle framework into a configured ad-hoc app, then runs this AppKit/WKWebView menu test in a private copy to prove that the actual linked native updater remains inactive without Developer ID. No signed release or install is proven by these tests. The test then invokes Window → Home through the actual menu item, checks its shortcut and verifies the requested Home path. An offline HTML file replaces the remote page. The second web view must have no Dock bridge. Window → Local Projects must restore the interrupted project. The test uses the actual hosted configuration with ephemeral storage and a fixture URL. It calls the local resume action and verifies the same isolated page retains its unsent draft. Frame autosave is disabled.
4. A second process reads the same temporary file. It must restore the edited goal and show the same interruption, saved answer and receipt without another save, extra message or model request beyond the empty catalog check. Python compares every field of the recovered JSON after each launch.
5. Four WKWebView PNGs appear in a unique build/native-smoke-* directory on success. Inspect first-local, first-home, reopen-local and reopen-home. The Home image is explicitly a navigation fixture. These captures exclude native window chrome. The test does not exercise hosted login, actual keyboard input, VoiceOver, the shipping executable's unmodified startup or real signed-in Home.

The compiler has 180 seconds. Each launch has a 25-second in-app timer and a 35-second outer timeout. A blocked or unavailable GUI, missing screenshot, denied bridge action or mismatched state fails the test. No retry against a hosted workspace occurs. On Linux, `python3 -B desktop/test/offline.py --check` checks instrumentation anchors only.
