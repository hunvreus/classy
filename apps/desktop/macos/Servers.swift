import Foundation

enum ClassyServer {
    static let local = URL(string: "http://127.0.0.1:3210")!

    static func matches(_ page: URL, origin: URL) -> Bool {
        let defaultPort = origin.scheme == "https" ? 443 : 80
        return page.scheme == origin.scheme && page.host?.lowercased() == origin.host?.lowercased()
            && (page.port ?? defaultPort) == (origin.port ?? defaultPort)
    }

    static func parse(_ input: String) -> URL? {
        guard var parts = URLComponents(string: input.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = parts.host?.lowercased(), !host.isEmpty,
              let scheme = parts.scheme?.lowercased(),
              scheme == "https" || (scheme == "http" && ["localhost", "127.0.0.1"].contains(host)),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              ["", "/"].contains(parts.path), (1...65535).contains(parts.port ?? 443)
        else { return nil }
        parts.scheme = scheme
        parts.host = host
        parts.path = ""
        if parts.port == (scheme == "https" ? 443 : 80) { parts.port = nil }
        return parts.url
    }
}

struct Servers {
    static let cloud = URL(string: "https://app.classy.md")!
    private(set) var list = [cloud]
    private(set) var selected: URL
    private(set) var names: [String: String] = [:]

    init(_ defaults: UserDefaults, initial: URL = Servers.initial) {
        func savedHost(_ value: String) -> URL? {
            guard let url = ClassyServer.parse(value) else { return nil }
            return url.absoluteString == "https://classy.md" ? Self.cloud : url
        }
        let saved = defaults.stringArray(forKey: "servers")
        selected = defaults.url(forKey: "origin").flatMap { savedHost($0.absoluteString) } ?? initial
        for value in (saved ?? [initial.absoluteString]) + [selected.absoluteString] {
            if let url = savedHost(value), !list.contains(url) { list.append(url) }
        }
        let stored = defaults.dictionary(forKey: "serverNames") as? [String: String] ?? [:]
        for url in list where url != Self.cloud {
            names[url.absoluteString] = stored[url.absoluteString]
        }
    }

    private static var initial: URL {
        (Bundle.main.object(forInfoDictionaryKey: "ClassyDefaultServer") as? String)
            .flatMap(ClassyServer.parse) ?? cloud
    }

    mutating func remove(_ url: URL) {
        guard url != Self.cloud else { return }
        list.removeAll { $0 == url }
        names[url.absoluteString] = nil
        if selected == url { selected = Self.cloud }
    }

    mutating func add(_ url: URL) -> Bool {
        guard !list.contains(url) else { return false }
        list.append(url)
        return true
    }

    mutating func select(_ url: URL) {
        if list.contains(url) { selected = url }
    }

    enum HostError: Error {
        case invalid(String)
    }

    mutating func apply(_ input: [String: String]) async throws(HostError) {
        guard let url = ClassyServer.parse(input["url"] ?? "") else {
            throw .invalid("Enter an HTTPS or local HTTP address without a path.")
        }
        let name = (input["name"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard name.utf16.count <= 64, !name.unicodeScalars.contains(where: {
            $0.properties.generalCategory == .control || (0x2028...0x202E).contains($0.value) || (0x2066...0x2069).contains($0.value)
        }) else { throw .invalid("Use a single line of up to 64 characters.") }
        guard name.lowercased() != "classy cloud" else { throw .invalid("Classy Cloud is reserved for app.classy.md.") }
        switch input["action"] {
        case "save":
            var next = self
            guard next.add(url) else { throw .invalid("This server is already saved.") }
            let result = await HostCheck.check(url)
            guard result == .ready else { throw .invalid(result.rawValue) }
            self = next
            names[url.absoluteString] = name.isEmpty ? nil : name
        case "rename" where url != Self.cloud && list.contains(url):
            names[url.absoluteString] = name.isEmpty ? nil : name
        case "remove" where url != Self.cloud && list.contains(url):
            remove(url)
        case "use" where list.contains(url):
            select(url)
        default:
            throw .invalid("Choose a saved server.")
        }
    }

    func commit(_ url: URL, to defaults: UserDefaults) {
        guard list.contains(url) else { return }
        defaults.set(list.map(\.absoluteString), forKey: "servers")
        defaults.set(names, forKey: "serverNames")
        defaults.set(url, forKey: "origin")
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum HostCheck: String {
    case ready = "Connected to Classy."
    case unavailable = "Couldn’t connect. Check the address and try again."
    case invalid = "This address didn’t return Classy sign-in options."
    case disabled = "This Classy server has no sign-in methods enabled."

    static func validate(_ data: Data) -> HostCheck {
        struct Methods: Decodable { let email, google, github: Bool }
        guard let methods = try? JSONDecoder().decode(Methods.self, from: data) else { return .invalid }
        return methods.email || methods.google || methods.github ? .ready : .disabled
    }

    static func check(_ url: URL) async -> HostCheck {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForResource = 8
        config.urlCredentialStorage = nil
        let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            let (bytes, response) = try await session.bytes(from: url.appendingPathComponent("api/navigation/auth-methods"))
            guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                  http.mimeType == "application/json" else { return .invalid }
            var data = Data()
            for try await byte in bytes {
                guard data.count < 4096 else { return .invalid }
                data.append(byte)
            }
            return validate(data)
        } catch { return .unavailable }
    }
}
