import AppKit
import SwiftTerm
// Exercise the same terminal and child-process environment as the installed app.
// Only ask the local executables for their versions. Do not send a model request.
let app = NSApplication.shared
Task { @MainActor in
    for tool in CrewTool.allCases {
        guard let path = tool.binary else {print("Missing", tool.title);exit(1)}
        let view = LocalProcessTerminalView(frame:NSRect(x:0,y:0,width:950,height:610))
        view.startProcess(executable:path,args:["--version"],environment:CrewTool.environment.map{$0.key+"="+$0.value},currentDirectory:FileManager.default.temporaryDirectory.path)
        for _ in 0..<150 {
            try await Task.sleep(for:.milliseconds(100))
            if !view.process.running { break }
        }
        try await Task.sleep(for:.milliseconds(300))
        let output=String(decoding:view.getTerminal().getBufferAsData(),as:UTF8.self).trimmingCharacters(in:.whitespacesAndNewlines)
        guard !view.process.running, output.contains(tool.rawValue) || output.contains(tool.title) else {print("Launch failed",tool.title);exit(1)}
        print(tool.title,output.prefix(70))
    }
    exit(0)
}
app.run()
