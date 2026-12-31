"""Two isolated WKWebView launches. No hosted service, model or user files."""
import base64
import json
import pathlib
import platform
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
EDITED = "Compare two recycled paper samples on Friday."
OTHER = dict(name="Plover Studio", goal="Review packaging", receipts=[], missions=[],
             messages=[dict(role="Chief of Staff", text="Check the box dimensions.")])
PROJECT = dict(name="Kestrel Paper", thesis="Test paper samples", goal="Check stock",
               notes="", pitch="", input="Review the paper sample plan.", missions=[], running=True,
               messages=[dict(role="Chief of Staff", text="**Compare two recycled paper samples.**")],
               receipts=[dict(goal="Prior paper sample", summary="Use recycled paper", runs=[])])
SEED = dict(index=0, ventures=[OTHER, PROJECT], night=False)
def home_fixture(resources):
    css = (resources / "typography.css").read_text()
    for name in ("GeistVF.woff", "GeistMonoVF.woff"):
        encoded = base64.b64encode((resources / name).read_bytes()).decode("ascii")
        css = css.replace(f'url("./{name}")', f'url(data:font/woff2;base64,{encoded})')
    return """<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:">
<title>Fixture Home</title><style>""" + css + """
p {font:var(--type-reading)}</style><main data-ws-chief><h1>Home · Kestrel Paper</h1>
<p data-answer>Offline navigation fixture</p><section data-answer>
<table><tr><td>Review samples on Friday</td></tr></table></section>
<button id="review">Review</button></main>"""


def instrument(source, sparkle_fixture=False):
    def change(old, new):
        nonlocal source
        if source.count(old) != 1:
            raise RuntimeError("Review changed native host before running: " + old)
        source = source.replace(old, new)

    change("Bundle.main.resourceURL!", "URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)")
    change('URL.applicationSupportDirectory.appendingPathComponent("Dock Desktop", isDirectory: true)',
           "URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)")
    change('window.setFrameAutosaveName("Dock Desktop")', "window.setContentSize(NSSize(width: 1160, height: 760))")
    change('if !CommandLine.arguments.contains("--local") {', 'if false {')
    change("let config=WKWebViewConfiguration()", """let config=WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()""")
    change("remote.load(URLRequest(url: url))", """guard url.path == "/home", url.query == nil else { exit(10) }
        remote.loadFileURL(fixture, allowingReadAccessTo: fixture)""")
    a = source.index("            let url = navigationAction.request.url")
    b = source.index("        let allowed = navigationAction.targetFrame?.isMainFrame == true && trusted", a)
    source = source[:a] + """            guard navigationAction.request.url == fixture else { exit(11) }
            decisionHandler(.allow)
            return
        }
""" + source[b:]
    change("            switch action {", """            if action == "models" {
                modelChecks += 1
                return reply([String](), nil)
            }
            if action == "machine" { return reply(["memory":16], nil) }
            if action == "inventory" { return reply([["name":"fixture","bytes":1000000] as [String:Any]],nil) }
            if action == "provider" {
                return reply(body["tool"] as? String == "codex" ? "account" : "signin",nil)
            }
            if action == "armFixture" {
                guard !armed, terminalVisits < 2, saves == 3 else { exit(14) }
                armed = true
                return reply(true,nil)
            }
            if action == "launchTool" {
                let expected = terminalVisits == 0 ? "Project: Kestrel Paper\\nCompare two recycled paper samples on Friday." : "Review the paper sample plan."
                guard armed, window.contentView === web, window.attachedSheet == nil,
                      body["tool"] as? String == "codex", body["goal"] as? String == expected
                      else { exit(15) }
                armed = false
                terminalVisits += 1
                let fake = NSWindow(contentRect:NSRect(x:100,y:100,width:500,height:320),
                                    styleMask:[.titled,.closable],backing:.buffered,defer:false)
                fake.isReleasedWhenClosed = false
                fake.title = "Fictional Codex session"
                fake.makeKeyAndOrderFront(nil)
                DispatchQueue.main.asyncAfter(deadline:.now() + 0.2) {
                    fake.close()
                    self.showWindow()
                    reply(["kind":"terminalOpened","tool":"codex"],nil)
                }
                return
            }
            if action == "closePower" { return reply(true,nil) }
            if action == "visits" { return reply(terminalVisits,nil) }
            if action == "save" { saves += 1 }
            guard action == "load" || action == "save" || (action == "resumeWorkspace" && smokePhase == 2) else {
                print("Unexpected bridge action", action)
                exit(12)
            }
            switch action {""")
    # A local build must never make a network check or claim an installer.
    # The only intercepted side effect is dismissal of the native alert.
    change("        alert.runModal()\n", """        guard alert.messageText == "This build cannot install updates",
              alert.informativeText.contains("Install an official Developer ID signed Dock release once"),
              alert.buttons.map({ $0.title }) == ["OK"] else { exit(23) }
        updateNotices += 1
""")
    if sparkle_fixture:
        change("        configureSignedUpdater()\n", """        configureSignedUpdater()
        #if DOCK_SIGNED_UPDATER_BUILD
        guard DockUpdatePolicy.hasValidConfiguration(Bundle.main.infoDictionary ?? [:]),
              !DockUpdatePolicy.canInstallUpdates, updaterController == nil else { exit(24) }
        #else
        exit(25)
        #endif
""")
    change("    private func loadPage() {", (HERE / "Smoke.swift").read_text() + """
    private func loadPage() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 25) { exit(13) }""")
    return source


def check(state):
    expected = json.loads(json.dumps(SEED))
    expected["index"] = 1
    item = expected["ventures"][1]
    item.update(running=False, lastAttempt="Interrupted",
                goal=EDITED)
    item["messages"].append(dict(role="Dock", text="The last run was interrupted. Completed drafts are saved."))
    if state != expected:
        raise RuntimeError("Unexpected state change in interrupted project")


def main():
    arguments = sys.argv[1:]
    sparkle_fixture = len(arguments) == 2 and arguments[0] == "--sparkle"
    source = instrument((HERE.parent / "main.swift").read_text(), sparkle_fixture)
    if arguments == ["--check"]:
        instrument((HERE.parent / "main.swift").read_text(), True)
        print("Native instrumentation anchors OK (including Sparkle fixture)")
        return
    if (arguments and not sparkle_fixture) or (platform.system(), platform.machine()) != ("Darwin", "arm64"):
        raise SystemExit("Use Apple Silicon with a GUI session: [--check | --sparkle /path/to/ad-hoc-fixture.app]")
    app = pathlib.Path(arguments[1]).resolve() if sparkle_fixture else ROOT / "build/Dock.app"
    resources = app / "Contents/Resources"
    if not (resources / "core.js").is_file():
        raise SystemExit("Run npm run desktop:build first")
    with tempfile.TemporaryDirectory(prefix="dock-offline-") as tmp:
        work = pathlib.Path(tmp).resolve()
        host = work / "main.swift"
        host.write_text(source)
        exe = work / "host"
        framework_args = []
        if sparkle_fixture:
            # Compile the instrumented host with the actual pinned framework
            # in a private copy of the *configured, ad-hoc* app. No valid
            # release identity, feed request, or install is ever attempted.
            signed_fixture = work / "DockFixture.app"
            subprocess.run(["ditto", app, signed_fixture], check=True, timeout=30)
            frameworks = signed_fixture / "Contents/Frameworks"
            resources = signed_fixture / "Contents/Resources"
            exe = signed_fixture / "Contents/MacOS/DockDesktop"
            framework_args = ["-D", "DOCK_SIGNED_UPDATER_BUILD",
                              "-F", str(frameworks), "-framework", "Sparkle",
                              "-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"]
        subprocess.run(["xcrun", "swiftc", "-target", "arm64-apple-macosx14.0",
                        host, HERE.parent / "OllamaBridge.swift", HERE.parent / "Power.swift", HERE.parent / "Updates.swift",
                        *framework_args, "-o", exe], check=True, timeout=180)
        if sparkle_fixture:
            subprocess.run(["codesign", "--force", "--sign", "-", "--timestamp=none", signed_fixture],
                           check=True, timeout=30)
            subprocess.run(["codesign", "--verify", "--deep", "--strict", signed_fixture], check=True, timeout=30)
        store = work / "store"
        store.mkdir()
        state = store / "workspace.json"
        state.write_text(json.dumps(SEED))
        (store / "home.html").write_text(home_fixture(resources))
        shots = {}
        for phase, saves in [("first", "3"), ("reopen", "0")]:
            subprocess.run([exe, resources, store, HERE / "offline.js", saves],
                           check=True, timeout=35)
            check(json.loads(state.read_text()))
            for page in ("local", "home"):
                path = store / (page + ".png")
                data = path.read_bytes()
                if not data.startswith(b"\x89PNG\r\n\x1a\n") or len(data) < 2000:
                    raise RuntimeError("Invalid WKWebView snapshot")
                shots[phase + "-" + page + ".png"] = data
                path.unlink()
        output = pathlib.Path(tempfile.mkdtemp(prefix="native-smoke-", dir=ROOT / "build"))
        for filename, data in shots.items():
            (output / filename).write_bytes(data)
        print("Four fixture snapshots in", output)


if __name__ == "__main__":
    main()
