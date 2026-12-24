// Inserted only into the temporary test copy of Desktop.
private var smokePhase = 0
private var modelChecks = 0
private var armed = false
private var terminalVisits = 0
private var saves = 0
private var fixture: URL { storage.appendingPathComponent("home.html") }

private func capture(_ view: WKWebView, _ name: String) async throws {
    try await Task.sleep(for: .milliseconds(300))
    let image = try await view.takeSnapshot(configuration: nil)
    guard image.size.width > 500, image.size.height > 300,
          let raw = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: raw),
          let png = bitmap.representation(using: .png, properties: [:]) else { exit(3) }
    try png.write(to: storage.appendingPathComponent(name + ".png"))
}

private func selectWindowItem(_ title: String, _ key: String) {
    guard let menu = NSApp.windowsMenu, let item = menu.item(withTitle: title),
          item.keyEquivalent == key, item.target === self else { exit(4) }
    menu.performActionForItem(at: menu.index(of: item))
}

func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    Task { @MainActor in
        do {
            if view === web && smokePhase == 0 {
                smokePhase = 1
                let js = try String(contentsOfFile: CommandLine.arguments[3], encoding: .utf8)
                let result = try await web.callAsyncJavaScript(js, arguments: [:], in: nil, contentWorld: .page)
                guard result as? String == "recovered", !showingWorkspace else { exit(5) }
                try await capture(web, "local")
                selectWindowItem("Home", "1")
            } else if view === online && smokePhase == 1 {
                smokePhase = 2
                guard showingWorkspace, view.url == fixture else { exit(6) }
                let safe = try await view.evaluateJavaScript(
                    "document.title === 'Fixture Home' && !window.webkit?.messageHandlers?.dock")
                guard safe as? Bool == true else { exit(7) }
                try await capture(view, "home")
                _ = try await view.evaluateJavaScript("window.fixtureDraft = 'Unsent workspace draft'")
                selectWindowItem("Local Projects", "0")
                try await Task.sleep(for: .milliseconds(400))
                let restored = try await web.evaluateJavaScript(
                    "document.querySelector('.recovery')?.innerText.includes('Interrupted')")
                guard restored as? Bool == true, !showingWorkspace, window.contentView === web,
                      !armed, terminalVisits == (saves == 3 ? 1 : 0), modelChecks == 1, saves == Int(CommandLine.arguments[4]) else { exit(8) }
                let resumed = try await web.callAsyncJavaScript(
                    "return await window.webkit.messageHandlers.dock.postMessage({action:'resumeWorkspace'})",
                    arguments: [:], in: nil, contentWorld: .page)
                let intact = try await view.evaluateJavaScript(
                    "window.fixtureDraft === 'Unsent workspace draft' && !window.webkit?.messageHandlers?.dock")
                guard resumed as? Bool == true, intact as? Bool == true,
                      showingWorkspace, online === view, parkedWorkspace == nil else { exit(16) }
                print("Local recovery, isolated Home and workspace draft restoration passed")
                exit(0)
            } else { exit(9) }
        } catch {
            print("Native smoke failed", error)
            exit(1)
        }
    }
}
