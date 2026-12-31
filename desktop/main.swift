import AppKit
import WebKit
import UniformTypeIdentifiers
import Darwin
#if DOCK_SIGNED_UPDATER_BUILD
import Sparkle
#endif

private enum ProjectPreview {
    static func read(_ folder: URL) -> [String: String] {
        var result = ["name": folder.lastPathComponent, "path": folder.path, "description": "", "readme": ""]
        guard folder.isFileURL else { return result }
        let directory = Darwin.open(folder.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC)
        guard directory >= 0 else { return result }
        defer { Darwin.close(directory) }

        // Resolve only these two names relative to the selected directory descriptor.
        // Reject links, devices, FIFOs, and large files before reading any content.
        func contents(_ name: String, limit: Int, prefixBytes: Int) -> Data? {
            let file = openat(directory, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
            guard file >= 0 else { return nil }
            defer { Darwin.close(file) }
            var info = stat()
            guard fstat(file, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
                  info.st_nlink == 1, info.st_size > 0, info.st_size <= limit else { return nil }
            var buffer = [UInt8](repeating: 0, count: min(Int(info.st_size), prefixBytes))
            let count = buffer.withUnsafeMutableBytes { Darwin.read(file, $0.baseAddress, $0.count) }
            guard count > 0 else { return nil }
            return Data(buffer.prefix(count))
        }
        if let data = contents("README.md", limit: 2_097_152, prefixBytes: 11_200), !data.contains(0) {
            result["readme"] = clean(String(decoding: data, as: UTF8.self), limit: 2800)
        }
        if let data = contents("package.json", limit: 131_072, prefixBytes: 131_072),
           let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let description = object["description"] as? String {
            result["description"] = clean(description, limit: 500)
        }
        return result
    }

    private static func clean(_ text: String, limit: Int) -> String {
        // Best-effort filtering for credentials mistakenly pasted into documentation.
        let keys = #"(?is)-----BEGIN [^-]*PRIVATE KEY-----.*?(?:-----END [^-]*PRIVATE KEY-----|$)"#
        let credentials = #"(?im)^.*(?:\b(?:password|passwd|secret|token|api[_ -]?key|authorization|[a-z_]+_(?:token|key|secret|password))["']?\s*[:=]|bearer\s+\S+|(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[a-z\d_-]{12,}|://[^/\s]+:[^/\s]+@|eyJ[\w-]+\.[\w-]+\.[\w-]+).*$"#
        let safe = text.replacingOccurrences(of: keys, with: "[redacted]", options: .regularExpression)
            .replacingOccurrences(of: credentials, with: "[redacted]", options: .regularExpression)
        return String(safe.trimmingCharacters(in: .whitespacesAndNewlines).prefix(limit))
    }
}

@MainActor
final class Desktop: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply, NSMenuItemValidation {
    private let entry = Bundle.main.resourceURL!.appendingPathComponent("index.html")
    private let storage = URL.applicationSupportDirectory.appendingPathComponent("Dock Desktop", isDirectory: true)
    private var workspace: URL { storage.appendingPathComponent("workspace.json") }
    private var parkedWorkspace: NSView?
    private var workspaceView: NSView?
    #if canImport(SwiftTerm)
    private var sessions: [UUID:CrewSession] = [:]
    #endif
    private let ollama = OllamaBridge()
    private var window: NSWindow!
    private var web: WKWebView!
    private var online: WKWebView?
    private var showingWorkspace = false
    private let location = NSTextField(labelWithString: "")
    private let localDevelopment = ProcessInfo.processInfo.environment["DOCK_WORKSPACE_URL"] == "http://localhost:3000/work"
    private var onlineURL: URL {
        URL(string: localDevelopment ? "http://localhost:3000/work" : "https://dock-harness.vercel.app/work")!
    }
    private var mouseMonitor: Any?
    private var mouseDown: NSEvent?
    private var updateMenuItem: NSMenuItem?
    #if DOCK_SIGNED_UPDATER_BUILD
    private let updaterDelegate = DockUpdaterDelegate()
    private var updaterController: SPUStandardUpdaterController?
    #endif

    func applicationDidFinishLaunching(_ notification: Notification) {
        makeMenus()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "dock")
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.underPageBackgroundColor = NSColor(white: 0.065, alpha: 1)

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1160, height: 760),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.minSize = NSSize(width: 890, height: 620)
        window.title = "Dock"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        window.isReleasedWhenClosed = false
        window.backgroundColor = web.underPageBackgroundColor
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("Dock Desktop")
        // JS messages arrive asynchronously, so retain the initiating mouse-down until release.
        mouseMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) { [weak self] event in
            self?.mouseDown = event.type == .leftMouseDown && event.window == self?.window ? event : nil
            return event
        }
        loadPage()
        if !CommandLine.arguments.contains("--local") {
            openWorkspace(projectID: nil, briefID: nil)
        }
        showWindow()
        NSApp.activate(ignoringOtherApps: true)
        configureSignedUpdater()
    }

    private func loadPage() {
        web.loadFileURL(entry, allowingReadAccessTo: entry.deletingLastPathComponent())
    }

    private func showWindow() {
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        if showingWorkspace { window.makeFirstResponder(online) }
        else { window.makeFirstResponder(web) }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showWindow()
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        #if canImport(SwiftTerm)
        for session in sessions.values { session.stop() }
        #endif
        if let mouseMonitor { NSEvent.removeMonitor(mouseMonitor) }
        ollama.cancel()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === online {
            if showingWorkspace || parkedWorkspace != nil { webView.reload() }
            return
        }
        ollama.cancel()
        loadPage()
    }

    private var origin: String { localDevelopment ? "http://localhost:3000" : "https://dock-harness.vercel.app" }
    private func matchesOrigin(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == onlineURL.scheme && url.host == onlineURL.host && url.port == onlineURL.port
            && url.user == nil && url.password == nil
    }

    private func makeHostedView() -> WKWebView {
        let config=WKWebViewConfiguration()
        // Add a Mac-only link to the Home composer. No native API is exposed to hosted content.
        let source = """
        if (location.origin === '\(origin)') {
          const link = () => {
            if (location.pathname !== '/home') return;
            const form = document.querySelector('dialog[open][aria-label="Crew brief"] form');
            if (!form || form.querySelector('[data-mac-route]')) return;
            const a=document.createElement('a');
            a.dataset.macRoute='true';
            a.href='dock-power://route';
            a.textContent='✦  Auto route on this Mac';
            a.style.cssText='display:block;text-align:center;color:inherit;border:1px solid var(--line-strong);border-radius:12px;padding:12px;margin-top:10px;font-weight:550';
            form.appendChild(a);
          };
          new MutationObserver(link).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open']});
          link();
        }
        """
        config.userContentController.addUserScript(WKUserScript(source:source,injectionTime:.atDocumentEnd,
            forMainFrameOnly:true,in:.world(name:"DockWorkspaceAPI")))
        return WKWebView(frame:.zero,configuration:config)
    }

    private func openWorkspace(projectID: UUID?, briefID: UUID?, inbox: Bool = false, work: Bool = false) {
        // Separate configuration, cookie store and script controller. This view has no native bridge.
        parkedWorkspace = nil
        let remote = online ?? makeHostedView()
        online = remote
        remote.navigationDelegate = self
        remote.allowsBackForwardNavigationGestures = true
        let shell = NSView(frame: window.contentView!.bounds)
        let home = NSButton(title: "On this Mac", target: self, action: #selector(returnToLocal))
        home.image = NSImage(systemSymbolName: "laptopcomputer", accessibilityDescription: nil)
        home.imagePosition = .imageLeading
        let back = NSButton(image: NSImage(systemSymbolName: "arrow.left", accessibilityDescription: "Back")!,
                            target: self, action: #selector(historyBack))
        let refresh = NSButton(image: NSImage(systemSymbolName: "arrow.clockwise", accessibilityDescription: "Reload")!,
                               target: self, action: #selector(refreshWorkspace))
        // Keep system controls on the native control scale, including the location label.
        let toolbarFont = NSFont.systemFont(ofSize: NSFont.systemFontSize, weight: .medium)
        location.font = toolbarFont
        home.font = toolbarFont
        location.textColor = .secondaryLabelColor
        location.lineBreakMode = .byTruncatingMiddle
        location.stringValue = "Connecting to Dock…"
        let power = NSButton(title:"Power your crew",target:self,action:#selector(powerCrew))
        power.font = toolbarFont
        power.image = NSImage(systemSymbolName:"sparkles",accessibilityDescription:nil)
        power.imagePosition = .imageLeading
        power.toolTip = "Set up AI or route your current brief (⌘⇧K)"
        let spacer = NSView()
        spacer.setContentHuggingPriority(.defaultLow,for:.horizontal)
        home.toolTip = "Local projects (⌘0)"
        back.toolTip = "Back"
        refresh.toolTip = "Reload"
        let header = NSStackView(views: [back, refresh, location, spacer, home, power])
        header.spacing = 8
        for view in [header as NSView, remote as NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            shell.addSubview(view)
        }
        NSLayoutConstraint.activate([
            header.leadingAnchor.constraint(equalTo: shell.leadingAnchor, constant: 90),
            header.trailingAnchor.constraint(equalTo: shell.trailingAnchor, constant: -20),
            header.centerYAnchor.constraint(equalTo: shell.topAnchor, constant: 23),
            remote.topAnchor.constraint(equalTo: shell.topAnchor, constant: 46),
            remote.leadingAnchor.constraint(equalTo: shell.leadingAnchor),
            remote.trailingAnchor.constraint(equalTo: shell.trailingAnchor),
            remote.bottomAnchor.constraint(equalTo: shell.bottomAnchor)
        ])
        showingWorkspace = true
        window.contentView = shell
        window.makeFirstResponder(remote)
        var url = projectID == nil && briefID == nil ? homeURL : onlineURL
        if inbox { url = inboxURL }
        if work { url = onlineURL }
        if let id = projectID { url.append(queryItems: [URLQueryItem(name: "venture", value: id.uuidString.lowercased())]) }
        if let id = briefID { url.append(queryItems: [URLQueryItem(name: "brief", value: id.uuidString.lowercased())]) }
        remote.load(URLRequest(url: url))
    }

    private var homeURL: URL { onlineURL.deletingLastPathComponent().appendingPathComponent("home") }
    @objc private func showHome() {
        if workspaceView != nil { leavePower(); web.evaluateJavaScript("window.dismissPower()"); return }
        if showingWorkspace { online?.load(URLRequest(url: homeURL)) }
        else { openWorkspace(projectID: nil, briefID: nil) }
        showWindow()
    }
    @objc private func powerCrew() {
        let fromWorkspace = showingWorkspace
        Task {
            var goal = "", project = ""
            // A user gesture reads the visible, unsubmitted Home form only.
            // Remote pages never receive the local message handler.
            if fromWorkspace, let online, matchesOrigin(online.url), online.url?.path == "/home" {
                let js = """
                if (location.origin !== expected) return [];
                const form = document.querySelector('dialog[open][aria-label="Crew brief"] form');
                return [form?.querySelector('textarea')?.value || '',form?.querySelector('select')?.value || ''];
                """
                if let input = try? await online.callAsyncJavaScript(js,arguments:["expected":origin],in:nil,
                            contentWorld:.world(name:"DockWorkspaceAPI")) as? [String], input.count == 2 {
                    goal = String(input[0].prefix(280))
                    project = String(input[1].prefix(150))
                }
            }
            if fromWorkspace && showingWorkspace {
                workspaceView = window.contentView
                showingWorkspace = false
                window.contentView = web
                window.makeFirstResponder(web)
            }
            do {
                _ = try await web.callAsyncJavaScript("window.openPower({goal,project,hosted})",
                    arguments:["goal":goal,"project":project,"hosted":fromWorkspace],in:nil,contentWorld:.page)
            } catch { leavePower() }
        }
    }
    private func leavePower() {
        if let shell = workspaceView {
            workspaceView = nil
            window.contentView = shell
            showingWorkspace = true
            window.makeFirstResponder(online)
        }
    }

    private var inboxURL: URL { onlineURL.deletingLastPathComponent().appendingPathComponent("inbox") }
    @objc private func showInbox() {
        guard workspaceView == nil else { showWindow(); return }
        if showingWorkspace { online?.load(URLRequest(url: inboxURL)) }
        else { openWorkspace(projectID: nil, briefID: nil, inbox: true) }
        showWindow()
    }
    // Restore the existing page, including unsent text. Never construct a URL from local content.
    @objc private func resumeWorkspace() {
        guard workspaceView == nil, !showingWorkspace else { showWindow(); return }
        if let shell = parkedWorkspace, let online {
            parkedWorkspace = nil
            window.contentView = shell
            showingWorkspace = true
            window.makeFirstResponder(online)
            if online.url == nil && !online.isLoading { online.load(URLRequest(url: homeURL)) }
            showWindow()
        } else { showHome() }
    }

    @objc private func historyBack() { online?.goBack() }
    @objc private func refreshWorkspace() {
        if online?.url == nil { online?.load(URLRequest(url: homeURL)) }
        else { online?.reload() }
    }
    @objc private func showLocalChief() {
        returnToLocal()
        web.evaluateJavaScript("window.dispatchEvent(new Event('dock-local-chief'))")
    }

    @objc private func returnToLocal() {
        guard workspaceView == nil else { showWindow(); return }
        showWindow()
        guard showingWorkspace else { return }
        parkedWorkspace = window.contentView
        showingWorkspace = false
        window.contentView = web
        window.makeFirstResponder(web)
        web.evaluateJavaScript("window.dispatchEvent(new Event('dock-return'))")
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if webView === online { location.stringValue = webView.url?.host ?? "" }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if webView === online, (error as NSError).code != NSURLErrorCancelled {
            location.stringValue = "Couldn’t connect. Check your connection and reload."
        }
    }

    private func workspaceAPI(project: UUID?, goal: String?, reply: @escaping @MainActor (Any?, String?) -> Void) {
        let staging = goal != nil
        guard let online, matchesOrigin(online.url) else {
            if staging { reply(nil, "Sign in to your Dock workspace first.") }
            else { reply([], nil) }
            return
        }
        let script = #"""
        if (location.origin !== expected) return null;
        const path = staging ? '/api/swarm' : '/api/ventures';
        const options = {mode:'same-origin', credentials:'same-origin', redirect:'error',
                         cache:'no-store', signal:AbortSignal.timeout(20000)};
        if (staging) {
          options.method = 'POST';
          options.headers = {'Content-Type':'application/json'};
          options.body = JSON.stringify({action:'compose', projectId: projectId || null, goal});
        }
        const response = await fetch(expected + path, options);
        if (!response.ok || response.url !== expected + path) return null;
        const data = await response.json();
        if (staging) return data?.ok && typeof data.brief?.id === 'string' ? data.brief.id.slice(0, 36) : null;
        const text = (s,n) => typeof s === 'string' ? s.slice(0,n).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim() : '';
        return Array.isArray(data?.ventures) ? data.ventures.slice(0,100).map(v=>({
          projectId:text(v?.projectId,36), name:text(v?.name,160), goal:text(v?.goal,2000)
        })) : [];
        """#
        let args: [String: Any] = ["expected": origin, "staging": staging,
                                   "projectId": project?.uuidString.lowercased() ?? "", "goal": goal ?? ""]
        Task {
            let result = try? await online.callAsyncJavaScript(script, arguments: args, in: nil,
                                                               contentWorld: .world(name: "DockWorkspaceAPI"))
            if staging {
                guard let id = result as? String, UUID(uuidString: id) != nil else {
                    return reply(nil, "Couldn’t confirm the proposal. Check your Dock workspace before retrying.")
                }
                reply(id, nil)
            } else {
                let projects = result as? [[String: String]] ?? []
                reply(projects.filter { UUID(uuidString: $0["projectId"] ?? "") != nil && $0["name"] != "" }, nil)
            }
        }
    }

    private func trusted(_ url: URL?) -> Bool {
        guard let url, url.isFileURL else { return false }
        return url.standardizedFileURL.path == entry.standardizedFileURL.path
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        if webView === online {
            let url = navigationAction.request.url
            if url?.absoluteString == "dock-power://route" {
                decisionHandler(.cancel)
                if showingWorkspace, navigationAction.navigationType == .linkActivated,
                   navigationAction.sourceFrame.isMainFrame, matchesOrigin(webView.url), webView.url?.path == "/home" {
                    powerCrew()
                }
                return
            }
            // WebKit uses about:srcdoc for sandboxed Tinker cards and about:blank
            // while switching preview frames. Never open either as the main page.
            let preview = navigationAction.targetFrame?.isMainFrame == false
                && matchesOrigin(webView.url)
                && (url?.absoluteString == "about:srcdoc" || url?.absoluteString == "about:blank")
            let allowed = preview || url?.scheme == "https" || matchesOrigin(url)
            if allowed, navigationAction.targetFrame == nil {
                decisionHandler(.cancel)
                webView.load(navigationAction.request)
                return
            }
            decisionHandler(allowed ? .allow : .cancel)
            return
        }
        let allowed = navigationAction.targetFrame?.isMainFrame == true && trusted(navigationAction.request.url)
        decisionHandler(allowed ? .allow : .cancel)
    }

    private func prepareStorage() throws {
        try FileManager.default.createDirectory(at: storage, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler reply: @escaping @MainActor (Any?, String?) -> Void) {
        guard message.webView === web, message.frameInfo.isMainFrame, trusted(message.frameInfo.request.url),
              let body = message.body as? [String: Any], let action = body["action"] as? String else {
            reply(nil, "Invalid Dock request.")
            return
        }
        do {
            switch action {
            case "machine":
                reply(CrewTool.machine(),nil)
            case "provider":
                guard let name=body["tool"] as? String, let tool=CrewTool(rawValue:name) else { return reply(nil,"Unknown app.") }
                Task { reply(await Task.detached { tool.status() }.value,nil) }
            case "closePower":
                leavePower()
                reply(true,nil)
            case "launchTool":
                #if canImport(SwiftTerm)
                guard window.contentView === web, window.attachedSheet == nil,
                      let name=body["tool"] as? String, let tool=CrewTool(rawValue:name),
                      let input=body["goal"] as? String, input.utf16.count <= 5000 else { return reply(nil,"Check your task.") }
                guard let path=tool.binary else {
                    let url=tool == .claude ? "https://code.claude.com/docs/en/setup" : "https://developers.openai.com/codex/cli/"
                    guard NSWorkspace.shared.open(URL(string:url)!) else { return reply(nil,"Could not open the provider setup page.") }
                    return reply(["kind":"setupOpened","tool":tool.rawValue],nil)
                }
                let goal = input.trimmingCharacters(in:.whitespacesAndNewlines)
                let choose = NSOpenPanel()
                choose.canChooseDirectories = true
                choose.canChooseFiles = false
                choose.prompt = "Open in "+tool.title
                choose.message = goal.isEmpty ? "Choose a trusted folder for this interactive session. Sign in directly in "+tool.title+"." :
                    "Choose a trusted project. "+tool.title+" will receive your task and can read files here. Provider usage and permissions apply."
                choose.beginSheetModal(for:window){ [weak self] result in
                    guard let self else { return reply(nil,"Could not confirm the terminal launch.") }
                    guard result == .OK, let folder=choose.url else {
                        return reply(["kind":"cancelled","tool":tool.rawValue],nil)
                    }
                    let session=CrewSession(), key=UUID()
                    sessions[key]=session
                    session.closed={ [weak self] in self?.sessions[key]=nil }
                    session.launch(tool:tool,executable:path,folder:folder,goal:goal)
                    // Window opened, not evidence of model execution or a completed task.
                    reply(["kind":"terminalOpened","tool":tool.rawValue],nil)
                }
                #else
                reply(nil,"Terminal unavailable in the test host.")
                #endif
            case "inventory":
                Task {
                    do { reply(try await ollama.inventory(),nil) }
                    catch { reply(nil,error.localizedDescription) }
                }
            case "cloudDraft":
                guard let goal=body["goal"] as? String, goal.utf16.count<=280, !goal.isEmpty else {return reply(nil,"Shorten your task to 280 characters.")}
                workspaceAPI(project:(body["projectId"] as? String).flatMap { UUID(uuidString:$0) },goal:goal){ [weak self] result,error in
                    guard let self,let id=result as? String else{return reply(nil,error ?? "Sign in to Dock first.")}
                    leavePower()
                    if !showingWorkspace {openWorkspace(projectID:nil,briefID:nil)}
                    var url=homeURL
                    url.append(queryItems:[URLQueryItem(name:"revision",value:id)])
                    online?.load(URLRequest(url:url))
                    reply(true,nil)
                }
            case "projects":
                workspaceAPI(project: nil, goal: nil, reply: reply)
            case "stage":
                guard let raw = body["projectId"] as? String, let id = UUID(uuidString: raw),
                      let goal = (body["goal"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !goal.isEmpty, goal.utf16.count <= 280 else {
                    return reply(nil, "Select a project and enter a goal of up to 280 characters.")
                }
                workspaceAPI(project: id, goal: goal, reply: reply)
            case "workspaceRoute":
                guard window.contentView === web, workspaceView == nil,
                      let path = body["path"] as? String else { return reply(false,nil) }
                // Only fixed hosted destinations. Never use a supplied URL or local project data.
                switch path {
                case "/home": showHome()
                case "/inbox": showInbox()
                case "/work": openWorkspace(projectID: nil, briefID: nil, work: true)
                default: return reply(nil,"Unknown workspace destination.")
                }
                reply(true,nil)
            case "resumeWorkspace":
                guard window.contentView === web, workspaceView == nil else { return reply(false,nil) }
                resumeWorkspace()
                reply(true,nil)
            case "workspace":
                let id = (body["projectId"] as? String).flatMap { UUID(uuidString: $0) }
                openWorkspace(projectID: id, briefID: (body["briefId"] as? String).flatMap { UUID(uuidString: $0) })
                reply(true, nil)
            case "selectProjects":
                guard window.attachedSheet == nil else { return reply(nil, "Finish the open dialog first.") }
                let panel = NSOpenPanel()
                panel.canChooseDirectories = true
                panel.canChooseFiles = false
                panel.allowsMultipleSelection = true
                panel.resolvesAliases = false
                panel.prompt = "Add Projects"
                panel.message = "Choose project folders. Dock reads only a README.md preview and the package.json description."
                panel.beginSheetModal(for: window) { response in
                    guard response == .OK else { return reply([], nil) }
                    let folders = panel.urls
                    Task {
                        let previews = await Task.detached(priority: .userInitiated) { folders.map(ProjectPreview.read) }.value
                        reply(previews, nil)
                    }
                }
            case "load":
                do { reply(try String(contentsOf: workspace, encoding: .utf8), nil) }
                catch CocoaError.fileReadNoSuchFile { reply("", nil) }
            case "save":
                guard let string = body["data"] as? String else { return reply(nil, "Missing workspace.") }
                let data = Data(string.utf8)
                _ = try JSONSerialization.jsonObject(with: data)
                try prepareStorage()
                try data.write(to: workspace, options: .atomic)
                reply(true, nil)
            case "reveal":
                try prepareStorage()
                reply(NSWorkspace.shared.open(storage), nil)
            case "export":
                guard let data = body["data"] as? String else { return reply(nil, "Missing Markdown.") }
                guard window.attachedSheet == nil else { return reply(nil, "Finish the open dialog first.") }
                let panel = NSSavePanel()
                panel.nameFieldStringValue = "Dock.md"
                panel.allowedContentTypes = [UTType(filenameExtension: "md") ?? .plainText]
                panel.canCreateDirectories = true
                panel.beginSheetModal(for: window) { response in
                    guard response == .OK, let url = panel.url else { return reply(false, nil) }
                    do {
                        try data.write(to: url, atomically: true, encoding: .utf8)
                        reply(true, nil)
                    } catch { reply(nil, error.localizedDescription) }
                }
            case "drag":
                if let mouseDown, NSEvent.pressedMouseButtons & 1 != 0 {
                    window.performDrag(with: mouseDown)
                }
                reply(true, nil)
            case "openOllama":
                guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.electron.ollama")
                        ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.ollama.Ollama")
                        ?? ["/Applications/Ollama.app", NSHomeDirectory() + "/Applications/Ollama.app"]
                            .first(where: { FileManager.default.fileExists(atPath: $0) }).map({ URL(fileURLWithPath: $0) })
                else { return reply(nil, "Install Ollama first.") }
                Task {
                    do {
                        _ = try await NSWorkspace.shared.openApplication(at: app, configuration: .init())
                        reply(true, nil)
                    } catch { reply(nil, error.localizedDescription) }
                }
            case "downloadOllama":
                reply(NSWorkspace.shared.open(URL(string: "https://ollama.com/download/mac")!), nil)
            case "models":
                Task {
                    do { reply(try await ollama.models(), nil) }
                    catch { reply(nil, error.localizedDescription) }
                }
            case "generate":
                guard let model = body["model"] as? String, let prompt = body["prompt"] as? String else {
                    return reply(nil, "Choose a model and enter a prompt.")
                }
                Task {
                    do { reply(try await ollama.generate(model: model, prompt: prompt, count: body["count"] as? Int ?? 0, benchmark:body["benchmark"] as? Bool == true), nil) }
                    catch is CancellationError { reply(nil, "Cancelled") }
                    catch { reply(nil, error.localizedDescription) }
                }
            case "cancel":
                ollama.cancel()
                reply(true, nil)
            default:
                reply(nil, "Unknown Dock action.")
            }
        } catch { reply(nil, error.localizedDescription) }
    }

    @objc private func showAboutDock() {
        let identity = DockBuildIdentity()
        NSApp.orderFrontStandardAboutPanel(options: [
            .credits: NSAttributedString(string: identity.provenanceDescription)
        ])
    }

    private func configureSignedUpdater() {
        #if DOCK_SIGNED_UPDATER_BUILD
        guard DockUpdatePolicy.canInstallUpdates, let item = updateMenuItem else { return }
        let controller = SPUStandardUpdaterController(startingUpdater: false,
            updaterDelegate: updaterDelegate, userDriverDelegate: nil)
        updaterController = controller
        // Route the native menu through our explicit user check (no web bridge).
        // Sparkle owns the update offer, Download, Install & Relaunch controls,
        // archive/signature validation and installation; it is not a web view.
        controller.startUpdater()
        item.toolTip = "Download and install a signed Dock update. Installation restarts Dock."
        #endif
    }

    @objc private func checkForUpdates() {
        #if DOCK_SIGNED_UPDATER_BUILD
        if let updaterController {
            guard updaterController.updater.canCheckForUpdates else { return }
            // Host drafts and native CLI sessions are not generally recoverable
            // after relaunch. Warn before offering the standard installer.
            let restart = NSAlert()
            restart.messageText = "Updating Dock may restart the app"
            restart.informativeText = "Save any unsent drafts and finish active terminal sessions before installing an update."
            restart.addButton(withTitle: "Check for Updates")
            restart.addButton(withTitle: "Cancel")
            guard restart.runModal() == .alertFirstButtonReturn else { return }
            updaterController.checkForUpdates(nil)
            return
        }
        #endif
        let identity = DockBuildIdentity()
        let alert = NSAlert()
        alert.messageText = "This build cannot install updates"
        alert.informativeText = "\(identity.releaseDescription) is running. Install an official Developer ID signed Dock release once to enable in-app updates. This local/test build will not download or install code."
        alert.addButton(withTitle: "OK")
        alert.runModal()
    }

    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        #if DOCK_SIGNED_UPDATER_BUILD
        if menuItem === updateMenuItem, let updaterController {
            return updaterController.updater.canCheckForUpdates
        }
        #endif
        return true
    }

    private func makeMenus() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let menu = NSMenu(title: title)
            bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = menu
            return menu
        }
        let app = menu("Dock")
        app.addItem(withTitle: "About Dock", action: #selector(showAboutDock), keyEquivalent: "").target = self
        let updates = app.addItem(withTitle: "Check for Updates…", action: #selector(checkForUpdates), keyEquivalent: "")
        updates.target = self
        updateMenuItem = updates
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Dock", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h").keyEquivalentModifierMask = [.command, .option]
        app.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Quit Dock", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = menu("Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let windows = menu("Window")
        windows.addItem(withTitle: "Workspace", action: #selector(resumeWorkspace), keyEquivalent: "4").target = self
        windows.addItem(withTitle: "Home", action: #selector(showHome), keyEquivalent: "1").target = self
        let power = windows.addItem(withTitle:"Power your crew",action:#selector(powerCrew),keyEquivalent:"k")
        power.target = self
        power.keyEquivalentModifierMask = [.command,.shift]
        windows.addItem(withTitle: "Inbox", action: #selector(showInbox), keyEquivalent: "2").target = self
        windows.addItem(withTitle: "Local Chief", action: #selector(showLocalChief), keyEquivalent: "3").target = self
        windows.addItem(withTitle: "Local Projects", action: #selector(returnToLocal), keyEquivalent: "0").target = self
        windows.addItem(.separator())
        windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windows.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = windows
        NSApp.mainMenu = bar
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let desktop = Desktop()
    app.setActivationPolicy(.regular)
    app.delegate = desktop
    withExtendedLifetime(desktop) { app.run() }
}
