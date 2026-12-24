import AppKit
import Darwin
#if canImport(SwiftTerm)
import SwiftTerm
#endif

enum CrewTool: String, CaseIterable {
    case claude, codex
    var title: String { self == .claude ? "Claude Code" : "Codex" }
    var binary: String? {
        let home = NSHomeDirectory()
        var paths = ["\(home)/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", "\(home)/.npm-global/bin"].map { $0 + "/" + rawValue }
        if self == .codex {
            paths += ["/Applications/Codex.app/Contents/Resources/codex",
                      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"]
        }
        return paths.first { FileManager.default.isExecutableFile(atPath: $0) }
    }
    static var environment: [String:String] {
        var env = ProcessInfo.processInfo.environment.filter {
            ["HOME","USER","LOGNAME","SHELL","TMPDIR","LANG","__CF_USER_TEXT_ENCODING"].contains($0.key)
        }
        env["PATH"] = NSHomeDirectory()+"/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        env["TERM"] = "xterm-256color"
        env["LANG"] = "en_US.UTF-8"
        return env
    }
    // Only return an authentication category, never a provider profile or credential.
    func status() -> String {
        guard let binary else { return "missing" }
        let process = Process(), pipe = Pipe()
        process.executableURL = URL(fileURLWithPath: binary)
        process.arguments = self == .claude ? ["auth","status","--json"] : ["login","status"]
        process.currentDirectoryURL = URL(fileURLWithPath: "/")
        process.environment = Self.environment
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = pipe
        process.standardError = pipe
        do { try process.run() } catch { return "unknown" }
        let deadline = Date().addingTimeInterval(10)
        while process.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
        if process.isRunning { process.terminate(); return "unknown" }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        if self == .claude, let info = try? JSONSerialization.jsonObject(with:data) as? [String:Any] {
            guard info["loggedIn"] as? Bool == true else { return "signin" }
            return info["authMethod"] as? String == "claude.ai" ? "account" : "other"
        }
        let text = String(decoding:data,as:UTF8.self).lowercased()
        if text.contains("not logged in") { return "signin" }
        if process.terminationStatus != 0 { return "unknown" }
        return text.contains("logged in using chatgpt") ? "account" : "other"
    }
    static func machine() -> [String:Any] {
        var bytes = [CChar](repeating:0,count:128), size = bytes.count
        let ok = sysctlbyname("machdep.cpu.brand_string",&bytes,&size,nil,0) == 0
        let disk = try? URL.homeDirectory.resourceValues(forKeys:[.volumeAvailableCapacityForImportantUsageKey])
        return ["chip":ok ? String(cString:bytes) : "Apple silicon",
                "memory":ProcessInfo.processInfo.physicalMemory / 1_073_741_824,
                "disk":(disk?.volumeAvailableCapacityForImportantUsage ?? 0) / 1_073_741_824]
    }
}
#if canImport(SwiftTerm)
@MainActor
final class CrewSession: NSObject, NSWindowDelegate {
    private let terminal = LocalProcessTerminalView(frame:NSRect(x:0,y:0,width:940,height:610))
    private let panel = NSWindow(contentRect:NSRect(x:0,y:0,width:940,height:610),
                                 styleMask:[.titled,.closable,.resizable,.miniaturizable], backing:.buffered,defer:false)
    var closed: (() -> Void)?
    func launch(tool:CrewTool, executable:String, folder:URL, goal:String) {
        panel.isReleasedWhenClosed = false
        panel.title = "Dock  ·  "+tool.title+"  /  "+folder.lastPathComponent
        panel.minSize = NSSize(width:650,height:400)
        panel.delegate = self
        panel.contentView = terminal
        panel.center()
        panel.makeKeyAndOrderFront(nil)
        panel.makeFirstResponder(terminal)
        var args: [String] = []
        if !goal.isEmpty {
            args = ["Task from Dock. Explain your progress in plain language. Ask before making changes. Do not push, publish or merge.\n\n"+goal]
            if tool == .codex { args = ["--sandbox","read-only"] + args }
            if tool == .claude { args = ["--permission-mode","plan"] + args }
        }
        terminal.startProcess(executable:executable,args:args,environment:CrewTool.environment.map { $0.key+"="+$0.value },currentDirectory:folder.path)
    }
    func windowWillClose(_ notification: Notification) {
        terminal.terminate()
        closed?()
    }
    func stop() { terminal.terminate() }
}
#endif
