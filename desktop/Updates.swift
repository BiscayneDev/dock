import Foundation

/// Public release awareness only. A stable GitHub tag is release metadata, not
/// proof that an archive is signed or notarized. This module never installs code.
struct DockMacVersion: Comparable {
    private let parts: [Int]

    init?(_ raw: String) {
        let pieces = raw.split(separator: ".", omittingEmptySubsequences: false)
        guard pieces.count == 3 else { return nil }
        let values = pieces.compactMap { piece -> Int? in
            guard !piece.isEmpty, piece.utf8.allSatisfy({ (48...57).contains($0) }),
                  let value = Int(piece), value <= 9999, String(value) == String(piece) else { return nil }
            return value
        }
        guard values.count == 3, values[0] > 0 else { return nil }
        parts = values
    }

    var value: String { parts.map(String.init).joined(separator: ".") }

    static func < (lhs: Self, rhs: Self) -> Bool {
        lhs.parts.lexicographicallyPrecedes(rhs.parts)
    }
}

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

enum DockUpdateNotice: Equatable {
    case noPublishedRelease
    case noCompatibleRelease
    case notNewer(version: String, notes: URL)
    case newer(version: String, notes: URL)
    case unavailable

    var title: String {
        switch self {
        case .noPublishedRelease: return "No published Mac release found"
        case .noCompatibleRelease: return "No compatible Mac release found"
        case .notNewer: return "No newer published Mac release"
        case .newer(let version, _): return "Dock \(version) release available"
        case .unavailable: return "Couldn’t check for updates"
        }
    }

    var explanation: String {
        switch self {
        case .noPublishedRelease: return "The official release channel has not returned a stable release."
        case .noCompatibleRelease: return "The latest published release is not recognized as a stable Dock for macOS release."
        case .notNewer(let version, _): return "The latest recognized published Mac release is \(version). Unreleased source builds may be newer."
        case .newer: return "A newer Mac release is listed. Release notes are available to review."
        case .unavailable: return "The release service could not be verified. Try again later."
        }
    }

    var notes: URL? {
        switch self {
        case .notNewer(_, let notes), .newer(_, let notes): return notes
        default: return nil
        }
    }
}

private final class DockNoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum DockUpdateCheck {
    static let releaseAPI = URL(string: "https://api.github.com/repos/BiscayneDev/dock/releases/latest")!
    static let releasesPage = URL(string: "https://github.com/BiscayneDev/dock/releases")!
    static let maxResponseBytes = 128 * 1024

    private struct Release: Decodable {
        let tag_name: String
        let draft: Bool
        let prerelease: Bool
        let html_url: String
    }

    static func evaluate(status: Int, data: Data, installedVersion: String) -> DockUpdateNotice {
        guard data.count <= maxResponseBytes else { return .unavailable }
        if status == 404 { return .noPublishedRelease }
        guard status == 200,
              let installed = DockMacVersion(installedVersion),
              let release = try? JSONDecoder().decode(Release.self, from: data),
              !release.draft, !release.prerelease else { return .unavailable }
        let prefix = "dock-macos-v"
        guard release.tag_name.hasPrefix(prefix),
              let candidate = DockMacVersion(String(release.tag_name.dropFirst(prefix.count))) else {
            return .noCompatibleRelease
        }
        // No server-controlled URL is ever opened. Only an exact, computed
        // canonical release notes page for this repository can be returned.
        let notes = releasesPage.appendingPathComponent("tag").appendingPathComponent(prefix + candidate.value)
        guard release.html_url == notes.absoluteString else { return .unavailable }
        return candidate > installed
            ? .newer(version: candidate.value, notes: notes)
            : .notNewer(version: candidate.value, notes: notes)
    }

    static func fetch(installedVersion: String) async -> DockUpdateNotice {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 10
        configuration.timeoutIntervalForResource = 15
        let session = URLSession(configuration: configuration, delegate: DockNoRedirects(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: releaseAPI)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue("2022-11-28", forHTTPHeaderField: "X-GitHub-Api-Version")
        request.setValue("DockMacReleaseCheck", forHTTPHeaderField: "User-Agent")
        do {
            let (bytes, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse,
                  http.url == releaseAPI,
                  http.expectedContentLength <= Int64(maxResponseBytes) else { return .unavailable }
            guard http.statusCode == 200 || http.statusCode == 404 else { return .unavailable }
            var data = Data()
            for try await byte in bytes {
                guard data.count < maxResponseBytes else { return .unavailable }
                data.append(byte)
            }
            return evaluate(status: http.statusCode, data: data, installedVersion: installedVersion)
        } catch {
            return .unavailable
        }
    }
}
