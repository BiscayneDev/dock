import Foundation

@main
struct UpdateTests {
    static func main() {
        let base = "https://github.com/BiscayneDev/dock/releases/tag/"
        func data(_ tag: String, url: String? = nil, draft: Bool = false,
                  prerelease: Bool = false) -> Data {
            try! JSONSerialization.data(withJSONObject: [
                "tag_name": tag, "html_url": url ?? base + tag,
                "draft": draft, "prerelease": prerelease,
                "assets": [["browser_download_url": "https://untrusted.invalid/file.zip"]]
            ])
        }
        func evaluate(_ status: Int = 200, _ body: Data, installed: String = "1.2.2") -> DockUpdateNotice {
            DockUpdateCheck.evaluate(status: status, data: body, installedVersion: installed)
        }
        func check(_ actual: DockUpdateNotice, _ expected: DockUpdateNotice, _ label: String) {
            precondition(actual == expected, label)
        }
        let notes = URL(string: base + "dock-macos-v1.2.10")!
        check(evaluate(200, data("dock-macos-v1.2.10")), .newer(version: "1.2.10", notes: notes), "Numeric compare, untrusted asset ignored")
        check(evaluate(200, data("dock-macos-v1.2.10"), installed: "1.2.10"), .notNewer(version: "1.2.10", notes: notes), "Equal")
        check(evaluate(200, data("dock-macos-v1.2.10"), installed: "2.0.0"), .notNewer(version: "1.2.10", notes: notes), "No downgrade")
        check(evaluate(404, Data()), .noPublishedRelease, "No published release")
        check(evaluate(200, data("v1.2.3")), .noCompatibleRelease, "Unrelated tag")
        check(evaluate(200, data("dock-macos-v1.2.3-beta")), .noCompatibleRelease, "Malformed version")
        check(evaluate(200, data("dock-macos-v1.2.3", draft: true)), .unavailable, "Draft")
        check(evaluate(200, data("dock-macos-v1.2.3", prerelease: true)), .unavailable, "Prerelease")
        check(evaluate(403, data("dock-macos-v1.2.3")), .unavailable, "Rate limited")
        check(evaluate(500, data("dock-macos-v1.2.3")), .unavailable, "Remote error")
        check(evaluate(302, data("dock-macos-v1.2.3")), .unavailable, "Redirect")
        check(evaluate(200, data("dock-macos-v1.2.3", url: "https://untrusted.invalid/file.zip")), .unavailable, "Foreign notes")
        check(evaluate(200, data("dock-macos-v1.2.3", url: base + "dock-macos-v1.2.3?redirect=evil")), .unavailable, "Noncanonical notes")
        check(evaluate(200, data("dock-macos-v1.2.3", url: "https://github.com/BiscayneDev/other/releases/tag/dock-macos-v1.2.3")), .unavailable, "Other repo")
        check(evaluate(200, Data("{}".utf8)), .unavailable, "Missing metadata")
        check(evaluate(200, Data(repeating: 0, count: DockUpdateCheck.maxResponseBytes + 1)), .unavailable, "Oversized")
        check(evaluate(200, data("dock-macos-v1.2.3"), installed: "unknown"), .unavailable, "Unknown local version")
        for bad in ["1", "1.2", "1.2.3.4", "1.2.03", "0.2.3", "1.-2.3", "1.2.+3", "1.2.3 ", "1.2.99999", "１.2.3"] {
            precondition(DockMacVersion(bad) == nil, bad)
        }
        precondition(DockMacVersion("1.2.3")?.value == "1.2.3")
        let identity = DockBuildIdentity(info: [
            "CFBundleShortVersionString": "1.2.2", "CFBundleVersion": "6",
            "DockSourceRevision": "abc", "DockSourceTree": "modified", "DockBuiltAt": "time"
        ])
        precondition(identity.releaseDescription == "Dock 1.2.2 (build 6)")
        precondition(identity.provenanceDescription.contains("Base source (modified): abc"))
        precondition(DockBuildIdentity(info: [:]).provenanceDescription.contains("unverified"))
        print("Version, release metadata, trust-boundary and build identity assertions passed")
    }
}
