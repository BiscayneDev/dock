import Foundation

private final class LocalOnlyDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor
final class OllamaBridge {
    private struct Failure: LocalizedError {
        let message: String
        init(_ message: String) { self.message = message }
        var errorDescription: String? { message }
    }
    private struct Model: Decodable {
        let name: String
        let size: Int64?
        let digest: String?
        let remote_host: String?
        let remote_model: String?
        let capabilities: [String]?
        var isLocal: Bool {
            !name.isEmpty && !name.lowercased().contains("cloud")
                && (remote_host ?? "").isEmpty && (remote_model ?? "").isEmpty
                && (capabilities?.contains("completion") ?? true)
        }
    }
    private struct Catalog: Decodable { let models: [Model] }
    private struct Answer: Decodable { let response: String }
    private struct Generation: Encodable {
        let model: String
        let prompt: String
        let stream = false
        // Keep one runner warm across the crew's sequential drafts. Limit the
        // context allocation even if a model advertises a 128K window.
        let keep_alive = "5m"
        let options = ["num_ctx": 3072, "num_predict": 256, "num_thread": 3]
    }

    private let session: URLSession
    private var active: Task<String, Error>?
    private var currentID: UUID?

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.urlCache = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        session = URLSession(configuration: config, delegate: LocalOnlyDelegate(), delegateQueue: nil)
    }
    deinit { session.invalidateAndCancel() }

    func inventory() async throws -> [[String:Any]] {
        let catalog: Catalog = try await request("tags")
        return catalog.models.filter(\.isLocal).map { ["name":$0.name,"bytes":$0.size ?? 0,"digest":($0.digest ?? "") as String] }
    }

    func models() async throws -> [String] {
        let catalog: Catalog = try await request("tags")
        return catalog.models.filter(\.isLocal).map(\.name)
    }

    func cancel() {
        active?.cancel()
        active = nil
        currentID = nil
    }

    func generate(model: String, prompt: String, count: Int = 0, benchmark: Bool = false) async throws -> String {
        guard !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw Failure("Enter a message first.")
        }
        guard active == nil else { throw Failure("Stop the current response first.") }
        let id = UUID()
        let task = Task<String, Error> {
            // Recheck immediately before sending. The model selected during setup may have changed.
            guard try await models().contains(model) else {
                throw Failure("Choose an installed local model. Refresh the list if you just added one.")
            }
            try Task.checkCancellation()
            var body = try JSONEncoder().encode(Generation(model: model, prompt: prompt))
            if benchmark {
                var payload = try JSONSerialization.jsonObject(with: body) as! [String:Any]
                payload["keep_alive"] = 0
                payload["options"] = ["num_ctx":1024,"num_predict":24,"num_thread":3,"temperature":0]
                body = try JSONSerialization.data(withJSONObject:payload)
            } else if (2...6).contains(count) {
                let keys = (1...count).map { "P"+String($0) }
                let row: [String: Any] = ["type":"object","properties":[
                    "score":["type":"integer","minimum":1,"maximum":10] as [String:Any],
                    "action":["type":"string"]
                ],"required":["score","action"],"additionalProperties":false]
                var payload = try JSONSerialization.jsonObject(with: body) as! [String:Any]
                payload["format"] = ["type":"object","properties":Dictionary(uniqueKeysWithValues:keys.map{ ($0,row) }),"required":keys,"additionalProperties":false] as [String:Any]
                payload["options"] = ["num_ctx":3072,"num_predict":512,"num_thread":3]
                body = try JSONSerialization.data(withJSONObject:payload)
            }
            let answer: Answer = try await request("generate", body: body, timeout:benchmark ? 180 : 300)
            try Task.checkCancellation()
            let content = answer.response.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !content.isEmpty else { throw Failure("The model returned no text. Try a different prompt or model.") }
            return content
        }
        currentID = id
        active = task
        defer {
            if currentID == id {
                active = nil
                currentID = nil
            }
        }
        return try await withTaskCancellationHandler {
            try await task.value
        } onCancel: { task.cancel() }
    }

    private func request<T: Decodable>(_ endpoint: String, body: Data? = nil, timeout:TimeInterval=300) async throws -> T {
        try Task.checkCancellation()
        let url = URL(string: "http://127.0.0.1:11434/api/")!.appendingPathComponent(endpoint)
        var req = URLRequest(url: url, timeoutInterval: body == nil ? 12 : timeout)
        if let body {
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = body
        }
        do {
            let (data, response) = try await session.data(for: req)
            try Task.checkCancellation()
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                throw Failure(body == nil ? "Restart Ollama and refresh the model list." :
                    "Ollama couldn’t run this model. Check available memory or choose a smaller model.")
            }
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            if Task.isCancelled || (error as? URLError)?.code == .cancelled { throw CancellationError() }
            if let failure = error as? Failure { throw failure }
            if error is DecodingError { throw Failure("Unexpected response. Update Ollama and try again.") }
            if (error as? URLError)?.code == .timedOut { throw Failure("Ollama timed out. Check the model and retry.") }
            throw Failure("Open Ollama on this Mac, then retry. Dock connects on port 11434.")
        }
    }
}
