// swift-tools-version: 6.0
import PackageDescription

// build.sh sets this internal manifest input only after copying, hashing and
// extracting the pinned upstream archive into its private temporary directory.
// Keep framework flags target-local: global swift build flags also affect
// SwiftTerm's host-side build-tool plugins, which must not load Sparkle.
let verifiedSparkleDirectory = Context.environment["DOCK_BUILD_VERIFIED_SPARKLE_DIR"]
let sparkleSwiftSettings: [SwiftSetting] = verifiedSparkleDirectory.map { directory in
    [
        .define("DOCK_SIGNED_UPDATER_BUILD", .when(platforms: [.macOS])),
        .unsafeFlags(["-F", directory], .when(platforms: [.macOS]))
    ]
} ?? []
let sparkleLinkerSettings: [LinkerSetting] = verifiedSparkleDirectory.map { directory in
    [
        .linkedFramework("Sparkle", .when(platforms: [.macOS])),
        .unsafeFlags(["-F", directory, "-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"],
                     .when(platforms: [.macOS]))
    ]
} ?? []

let package = Package(
    name: "DockDesktop", platforms: [.macOS(.v14)],
    dependencies: [.package(url:"https://github.com/migueldeicaza/SwiftTerm.git", exact:"1.21.0")],
    targets: [.executableTarget(name:"DockDesktop",dependencies:["SwiftTerm"],path:".",
        exclude:["test","build.sh","fetch-sparkle.sh","release-macos.sh","release-appcast.py","RELEASING.md","README.md","LICENSE","index.html","style.css","workstation.css","typography.css","scenery.css","bundle.mjs","dock.js","icons.js","AppIcon.icns","sail.svg","GeistMonoVF.woff","GeistVF.woff","Geist-LICENSE","lucide-LICENSE","power.js","power.css","routing.js"],
        sources:["main.swift","OllamaBridge.swift","Power.swift","Updates.swift"],
        swiftSettings:sparkleSwiftSettings, linkerSettings:sparkleLinkerSettings)],
    swiftLanguageModes:[.v5])
