import FileProvider

// Link the actual Swift bridge and Rust library against a disposable device.
// This executable handles a single request. It never registers a Finder domain.
struct Registration {
    let origin, token: String
    let offline = false
    static let input = Result {
        try JSONDecoder().decode([String: String].self, from: Data((readLine() ?? "").utf8))
    }

    static func read(_ device: String) throws -> Registration {
        let suffix = "/api/sync"
        guard let endpoint = ProcessInfo.processInfo.environment["CLASSY_TREE_URL"],
              endpoint.hasPrefix("http://127.0.0.1:"), endpoint.hasSuffix(suffix),
              let token = try input.get()["token"] else { throw CocoaError(.fileReadCorruptFile) }
        return Registration(origin: String(endpoint.dropLast(suffix.count)), token: token)
    }

    static func cache(_ device: String) throws -> URL {
        let base = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        return device == "test" ? base : base.appendingPathComponent(device, isDirectory: true)
    }
}

struct SyncIssue {
    let path, reason, identifier: String
    static func record(_ id: String, in directory: URL, issue: SyncIssue?) throws {
        precondition(issue == nil, "Unexpected rejected upload")
    }
}

@main
struct TestProvider {
    struct Result: Encodable {
        var items: [Entry]?
        var item: Entry?
        var merged: Bool?
        var code: String?
    }

    static func main() throws {
        let layout = try Registration.input.get()["layout"]
        let id = NSFileProviderDomainIdentifier(rawValue: layout == nil ? "test" : WorkspaceMount.domainID)
        if let layout {
            let first = try WorkspaceMount.adding("one", label: "Design", offline: true, to: [])
            var index = try WorkspaceMount.adding("two", label: "Design", offline: false, to: first)
            if layout == "pause" { index[0].paused = true }
            if layout == "remove" { index.removeFirst() }
            try WorkspaceMount.save(index)
        }
        let domain = NSFileProviderDomain(identifier: id, displayName: "Test Drive")
        let bridge = Bridge(domain)
        var input = try Registration.input.get()
        input.removeValue(forKey: "token")
        var result = Result()
        do {
            if input["op"] == "create" {
                guard let id = input["id"], let parent = input["parent"], let name = input["name"],
                      let path = input["path"] else { throw CocoaError(.fileReadCorruptFile) }
                let entry = Entry(id: id, parent: parent, name: name, kind: "file", version: "1", size: 0)
                let item = DriveItem(entry, offline: false)
                input = try DriveItem.creation(item, contents: URL(fileURLWithPath: path), options: [])
                _ = try bridge.list().entry(item.parentItemIdentifier)
            }
            if layout != nil && input["op"] == "list" {
                result = Result(items: try bridge.list().rows)
            } else {
                let (response, _) = try bridge.call(input)
                result = Result(items: response.items, item: response.item, merged: response.merged)
            }
        } catch let error as NSFileProviderError {
            switch error.code {
            case .cannotSynchronize: result.code = "paused"
            case .noSuchItem: result.code = "missing"
            case .serverUnreachable: result.code = "connection"
            case .notAuthenticated: result.code = "auth"
            case .versionNoLongerAvailable: result.code = "version"
            default: throw error
            }
        }
        print(String(decoding: try JSONEncoder().encode(result), as: UTF8.self))
    }
}
