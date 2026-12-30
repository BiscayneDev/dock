// Inserted only into the temporary test copy of Desktop.
private var smokePhase = 0
private var modelChecks = 0
private var armed = false
private var terminalVisits = 0
private var saves = 0
private var updateRequests = 0
private var updateNotices = 0

private func fixtureUpdateCheck() async -> DockUpdateNotice {
    updateRequests += 1
    try? await Task.sleep(for: .milliseconds(200))
    return .newer(version: "1.2.3", notes: DockUpdateCheck.releasesPage.appendingPathComponent("tag/dock-macos-v1.2.3"))
}

private func verifyUpdateMenu() async throws {
    let page = window.contentView
    guard let menu = NSApp.mainMenu?.item(withTitle: "Dock")?.submenu,
          let item = menu.item(withTitle: "Check for Updates…"),
          item.target === self,
          menu.item(withTitle: "About Dock")?.target === self else { exit(20) }
    menu.performActionForItem(at: menu.index(of: item))
    guard checkingUpdates, item.title == "Checking for Updates…", !validateMenuItem(item) else { exit(21) }
    // Repeated invocation must not produce a second request or notice.
    checkForUpdates()
    for _ in 0..<30 where checkingUpdates {
        try await Task.sleep(for: .milliseconds(100))
    }
    guard !checkingUpdates, item.title == "Check for Updates…", validateMenuItem(item),
          updateRequests == 1, updateNotices == 1, window.contentView === page else { exit(22) }
    print("Native Dock update menu, single request, release notice, and unchanged workspace passed")
}

private var fixture: URL { storage.appendingPathComponent("home.html") }

// Resize the real window, then sample the WK viewport after layout. The hosted
// document is an offline font fixture, never a logged-in workspace.
private func inspectType(_ view: WKWebView, local: Bool) async throws {
    if local {
        _ = try await view.evaluateJavaScript("document.querySelector('[data-act=chat]').click()")
    }
    for size in [NSSize(width:890,height:620), NSSize(width:1099,height:760),
                 NSSize(width:1100,height:760), NSSize(width:1160,height:760)] {
        if size.width == 890 {
            window.setFrame(NSRect(origin:window.frame.origin,size:window.minSize), display:true)
        } else {
            window.setContentSize(size)
        }
        window.contentView?.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(220))
        let js = """
        await document.fonts.ready;
        const text = document.querySelector('[data-answer]');
        const style = getComputedStyle(text);
        const action = document.querySelector('[data-act=send],#review');
        const box = action.getBoundingClientRect();
        const faces = [];
        for (const family of ['DockGeist','DockMono']) {
            const spec = '400 16px ' + family;
            const loaded = await document.fonts.load(spec, 'Partnership');
            const ctx = document.createElement('canvas').getContext('2d');
            const width = font => { ctx.font = font; return ctx.measureText('Review 012345 WWW iii').width };
            if (!loaded.length || loaded[0].status !== 'loaded' ||
                width(spec + ', serif') === width('400 16px serif')) throw Error('Font fallback ' + family);
            faces.push(loaded[0].family);
        }
        const hit = document.elementFromPoint(box.left+box.width/2,box.top+box.height/2);
        const td = document.querySelector('td');
        if (!style.fontFamily.includes('DockGeist') || style.fontSize !== '16px' ||
            Math.abs(parseFloat(style.lineHeight)-26.4) > 0.2 ||
            (td && getComputedStyle(td).fontSize !== '14px') ||
            document.documentElement.scrollWidth > innerWidth + 1 ||
            !action.contains(hit) || box.bottom > innerHeight + 1 || box.right > innerWidth + 1)
          throw Error('Type or control overflow at ' + innerWidth);
        return [innerWidth,innerHeight,faces.join(','),style.fontSize,style.lineHeight,td?'table':'local'].join(' ');
        """
        let value = try await view.callAsyncJavaScript(js, arguments: [:], in: nil, contentWorld: .page)
        guard let report = value as? String else { exit(17) }
        print("Type probe", size.width, view.bounds.size, report)
        guard report.hasPrefix(String(Int(size.width)) + " ") else { exit(18) }
    }
    if local {
        _ = try await view.evaluateJavaScript("document.querySelector('[data-act=brief]').click()")
    }
}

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
                try await verifyUpdateMenu()
                try await inspectType(web, local:true)
                try await capture(web, "local")
                selectWindowItem("Home", "1")
            } else if view === online && smokePhase == 1 {
                smokePhase = 2
                guard showingWorkspace, view.url == fixture else { exit(6) }
                let safe = try await view.evaluateJavaScript(
                    "document.title === 'Fixture Home' && !window.webkit?.messageHandlers?.dock")
                guard safe as? Bool == true else { exit(7) }
                try await inspectType(view, local:false)
                try await capture(view, "home")
                _ = try await view.evaluateJavaScript("window.fixtureDraft = 'Unsent workspace draft'")
                selectWindowItem("Local Projects", "0")
                try await Task.sleep(for: .milliseconds(400))
                let restored = try await web.evaluateJavaScript(
                    "document.querySelector('.recovery')?.innerText.includes('Interrupted')")
                guard restored as? Bool == true, !showingWorkspace, window.contentView === web,
                      !armed, terminalVisits == (saves == 3 ? 2 : 0), modelChecks == 1, saves == Int(CommandLine.arguments[4]) else { exit(8) }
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
