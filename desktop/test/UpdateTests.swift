import Foundation

@main
struct UpdateTests {
    static func main() {
        let key = Data(repeating: 31, count: 32).base64EncodedString()
        var valid: [String: Any] = [
            "CFBundleIdentifier": DockUpdatePolicy.bundleIdentifier,
            "SUFeedURL": DockUpdatePolicy.feed,
            "SUPublicEDKey": key,
            "SUSignedFeedFailureExpirationInterval": 0
        ]
        for (name, value) in DockUpdatePolicy.requiredFlags { valid[name] = value }
        precondition(DockUpdatePolicy.hasValidConfiguration(valid))
        precondition(!DockUpdatePolicy.hasValidConfiguration([:]), "Missing plist is not a release")
        for (name, value) in DockUpdatePolicy.requiredFlags {
            var bad = valid
            bad[name] = !value
            precondition(!DockUpdatePolicy.hasValidConfiguration(bad), "Weakened flag: " + name)
            bad.removeValue(forKey: name)
            precondition(!DockUpdatePolicy.hasValidConfiguration(bad), "Missing flag: " + name)
        }
        for invalid in ["", "http://dock-harness.vercel.app/updates/macos/appcast.xml",
                        DockUpdatePolicy.feed + "?x=y", "https://other.invalid/appcast.xml"] {
            var bad = valid
            bad["SUFeedURL"] = invalid
            precondition(!DockUpdatePolicy.hasValidConfiguration(bad), "Wrong feed")
        }
        for invalid in ["", key + "=", Data(repeating: 1, count: 31).base64EncodedString()] {
            var bad = valid
            bad["SUPublicEDKey"] = invalid
            precondition(!DockUpdatePolicy.hasValidConfiguration(bad), "Wrong EdDSA key")
        }
        var bad = valid
        bad["SUSignedFeedFailureExpirationInterval"] = 1728000
        precondition(!DockUpdatePolicy.hasValidConfiguration(bad), "Signed feed must stay required")
        bad = valid
        bad["CFBundleIdentifier"] = "so.shipyard.somewhere.else"
        precondition(!DockUpdatePolicy.hasValidConfiguration(bad), "Wrong bundle")
        precondition(!DockUpdatePolicy.canInstallUpdates, "This fixture is not installed as a signed release")
        if CommandLine.arguments.count == 2 {
            let bundleURL = URL(fileURLWithPath: CommandLine.arguments[1])
            guard let info = Bundle(url: bundleURL)?.infoDictionary else { fatalError("Missing test build") }
            precondition(DockUpdatePolicy.hasValidConfiguration(info), "Configured test app")
            precondition(!DockUpdatePolicy.isDeveloperIDApplication(bundleURL), "Reject configured but ad-hoc app")
        }
        let identity = DockBuildIdentity(info: [
            "CFBundleShortVersionString": "1.2.3", "CFBundleVersion": "7",
            "DockSourceRevision": "abc", "DockSourceTree": "modified", "DockBuiltAt": "time"
        ])
        precondition(identity.releaseDescription == "Dock 1.2.3 (build 7)")
        precondition(identity.provenanceDescription.contains("Base source (modified): abc"))
        precondition(DockBuildIdentity(info: [:]).provenanceDescription.contains("unverified"))
        print("Signed update trust boundaries and build identity assertions passed")
    }
}
