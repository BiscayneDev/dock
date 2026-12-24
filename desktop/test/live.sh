#!/bin/bash
# Run from the Dock checkout after npm run desktop:build.
set -eu
src="$(cd "$(dirname "$0")/.." && pwd)"
resources="$src/../build/Dock.app/Contents/Resources"
script="$src/test/weekly.js"
snapshot="$src/../build/weekly.png"
if [[ "${1:-}" == power ]]; then
    script="$src/test/power.js"
    snapshot="$src/../build/power.png"
fi
test -f "$resources/index.html" || { echo 'Run npm run desktop:build first.' >&2; exit 1; }
tmp="$(mktemp -d "${TMPDIR:-/tmp}/dock-test.XXXXXXXX")"
trap 'rm -rf "$tmp"' EXIT
python3 - "$src/main.swift" "$tmp/main.swift" <<'PY'
import pathlib, sys
s = pathlib.Path(sys.argv[1]).read_text()
def replace(old, new):
    global s
    assert s.count(old) == 1, old
    s = s.replace(old, new)
replace('Bundle.main.resourceURL!', 'URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)')
replace('URL.applicationSupportDirectory.appendingPathComponent("Dock Desktop", isDirectory: true)', 'URL(fileURLWithPath: CommandLine.arguments[4], isDirectory: true)')
replace('window.setFrameAutosaveName("Dock Desktop")', 'window.setContentSize(NSSize(width: Double(ProcessInfo.processInfo.environment["WIDTH"] ?? "") ?? 1160, height: Double(ProcessInfo.processInfo.environment["HEIGHT"] ?? "") ?? 760))')
replace('if CommandLine.arguments.contains("--workspace") || UserDefaults.standard.bool(forKey: "reopenWorkspace") {', 'if false {')
replace('let config = WKWebViewConfiguration()', 'let config = WKWebViewConfiguration(); config.websiteDataStore = .nonPersistent()')
replace('    private func loadPage() {', r'''
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        Task {
            do {
                let js = try String(contentsOfFile: CommandLine.arguments[2], encoding: .utf8)
                let value = try await webView.callAsyncJavaScript(js, arguments: [:], in: nil, contentWorld: .page)
                print("JS result", value ?? "undefined")
                try await Task.sleep(for: .milliseconds(280))
                let image = try await webView.takeSnapshot(configuration: nil)
                guard let raw = image.tiffRepresentation, let bits = NSBitmapImageRep(data: raw),
                      let png = bits.representation(using: .png, properties: [:]) else { exit(3) }
                try png.write(to: URL(fileURLWithPath: CommandLine.arguments[3]))
                print("Snapshot", CommandLine.arguments[3])
                exit(0)
            } catch {
                print("Smoke failure", error, (error as NSError).userInfo)
                exit(1)
            }
        }
    }
    private func loadPage() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 440) { print("Smoke test timed out"); exit(2) }
''')

pathlib.Path(sys.argv[2]).write_text(s)
PY
swiftc -target arm64-apple-macos14.0 "$tmp/main.swift" "$src/OllamaBridge.swift" "$src/Power.swift" -o "$tmp/smoke"
"$tmp/smoke" "$resources" "$script" "$snapshot" "$tmp/storage"
