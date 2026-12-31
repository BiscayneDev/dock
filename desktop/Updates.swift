import Foundation
import Security

struct DockBuildIdentity {
    let version: String
    let build: String
    let source: String
    let tree: String
    let builtAt: String

    init(info: [String: Any] = Bundle.main.infoDictionary ?? [:]) {
        version = info["CFBundleShortVersionString"] as? String ?? "Unknown"
        build = info["CFBundleVersion"] as? String ?? "Unknown"
        source = info["DockSourceRevision"] as? String ?? "Unavailable"
        tree = info["DockSourceTree"] as? String ?? "unverified"
        builtAt = info["DockBuiltAt"] as? String ?? "Unavailable"
    }

    var releaseDescription: String { "Dock \(version) (build \(build))" }
    var provenanceDescription: String {
        let sourceLabel = tree == "clean" ? "Source" : "Base source (\(tree))"
        return "\(sourceLabel): \(source)\nBuilt: \(builtAt)"
    }
}

/// The trusted updater is only enabled in a Developer ID signed, configured
/// release. A development build never trusts a feed or downloads executable code.
enum DockUpdatePolicy {
    static let feed = "https://dock-harness.vercel.app/updates/macos/appcast.xml"
    static let bundleIdentifier = "so.shipyard.dock.desktop"
    static let requiredFlags = [
        "SUVerifyUpdateBeforeExtraction": true,
        "SURequireSignedFeed": true,
        "SURequireFeedBundleIdentifier": true,
        "SUAllowsKeyRotationBeforeExtraction": false,
        "SUAllowsPackageUpdates": false,
        "SUEnableAutomaticChecks": false,
        "SUAutomaticallyUpdate": false,
        "SUAllowsAutomaticUpdates": false,
        "SUEnableSystemProfiling": false,
        "SUEnableJavaScript": false
    ]

    static func hasValidConfiguration(_ info: [String: Any]) -> Bool {
        guard info["CFBundleIdentifier"] as? String == bundleIdentifier,
              info["SUFeedURL"] as? String == feed,
              let key = info["SUPublicEDKey"] as? String,
              let decoded = Data(base64Encoded: key), decoded.count == 32,
              decoded.base64EncodedString() == key,
              info["SUSignedFeedFailureExpirationInterval"] as? Int == 0
        else { return false }
        return requiredFlags.allSatisfy { name, required in
            info[name] as? Bool == required
        }
    }

    static func isDeveloperIDApplication(_ bundle: URL) -> Bool {
        // Swift imports SecCSFlags as an OptionSet; the C default macro
        // is not exported by every SDK. Empty flags are the default.
        let flags: SecCSFlags = []
        var code: SecStaticCode?
        var requirement: SecRequirement?
        // Reject ad-hoc, local developer, and other bundle identities. Sparkle
        // separately verifies signing identity continuity on proposed updates.
        let expression = "identifier \"so.shipyard.dock.desktop\" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
        guard SecStaticCodeCreateWithPath(bundle as CFURL, flags, &code) == errSecSuccess,
              let code,
              SecRequirementCreateWithString(expression as CFString, flags, &requirement) == errSecSuccess,
              let requirement else { return false }
        return SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: UInt32(kSecCSStrictValidate | kSecCSCheckNestedCode | kSecCSCheckAllArchitectures)), requirement) == errSecSuccess
    }

    static var canInstallUpdates: Bool {
        hasValidConfiguration(Bundle.main.infoDictionary ?? [:])
            && isDeveloperIDApplication(Bundle.main.bundleURL)
    }
}

#if DOCK_SIGNED_UPDATER_BUILD
import Sparkle

/// Use Sparkle's own standard update UI, verification, atomic installer and
/// user-approved relaunch. Never let defaults select a different feed or
/// initiate a background check; the only caller is the native menu.
@MainActor
final class DockUpdaterDelegate: NSObject, SPUUpdaterDelegate {
    func feedURLString(for updater: SPUUpdater) -> String? { DockUpdatePolicy.feed }

    func updater(_ updater: SPUUpdater, mayPerform updateCheck: SPUUpdateCheck) throws {
        guard updateCheck == .updates else {
            throw NSError(domain: "so.shipyard.dock.desktop.updates", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "Use Check for Updates in the Dock menu."])
        }
    }
}
#endif
