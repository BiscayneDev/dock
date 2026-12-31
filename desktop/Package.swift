// swift-tools-version: 6.0
import PackageDescription
let package = Package(
    name: "DockDesktop", platforms: [.macOS(.v14)],
    dependencies: [.package(url:"https://github.com/migueldeicaza/SwiftTerm.git", exact:"1.21.0")],
    targets: [.executableTarget(name:"DockDesktop",dependencies:["SwiftTerm"],path:".",
        exclude:["test","build.sh","fetch-sparkle.sh","release-macos.sh","release-appcast.py","RELEASING.md","README.md","LICENSE","index.html","style.css","workstation.css","typography.css","scenery.css","bundle.mjs","dock.js","icons.js","AppIcon.icns","sail.svg","GeistMonoVF.woff","GeistVF.woff","Geist-LICENSE","lucide-LICENSE","power.js","power.css","routing.js"],
        sources:["main.swift","OllamaBridge.swift","Power.swift","Updates.swift"])],
    swiftLanguageModes:[.v5])
