import FileProvider

// Only the Editor host writes this index. Each workspace keeps its own Keychain
// credential and sync database, even when two servers return the same item ID.
struct WorkspaceMount: Codable, Equatable {
    static let domainID = "classy.workspaces"
    let device: String
    let name: String
    var offline: Bool
    var paused: Bool

    var root: NSFileProviderItemIdentifier { .init(scoped("root")) }
    func scoped(_ id: String) -> String { device + ":" + id }

    static func resolve(_ id: String, in mounts: [Self]) throws -> (Self, String) {
        guard let split = id.firstIndex(of: ":"),
              let mount = mounts.first(where: { $0.device == id[..<split] }) else {
            throw NSFileProviderError(.noSuchItem)
        }
        let raw = String(id[id.index(after: split)...])
        guard !raw.isEmpty else { throw NSFileProviderError(.noSuchItem) }
        return (mount, raw)
    }

    static func adding(_ device: String, label: String, offline: Bool, to mounts: [Self]) throws -> [Self] {
        guard !device.isEmpty, !device.contains(":"), device != domainID else { throw CocoaError(.fileWriteInvalidFileName) }
        var result = mounts
        if let index = result.firstIndex(where: { $0.device == device }) {
            result[index].offline = offline
            result[index].paused = false
            return result
        }

        let invalid = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/:"))
        let cleaned = label.components(separatedBy: invalid).joined(separator: "–")
            .trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
        var base = cleaned.isEmpty ? "Workspace" : cleaned
        while base.utf8.count > 220 { base.removeLast() }
        if base.isEmpty { base = "Workspace" }
        var candidate = base
        var n = 2
        while result.contains(where: { $0.name.caseInsensitiveCompare(candidate) == .orderedSame }) {
            candidate = "\(base) (\(n))"
            n += 1
        }
        result.append(Self(device: device, name: candidate, offline: offline, paused: false))
        return result
    }

    static func load() throws -> [Self] {
        let file = try Registration.cache(domainID).appendingPathComponent("workspaces.json")
        do { return try JSONDecoder().decode([Self].self, from: Data(contentsOf: file)) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return [] }
    }

    static func save(_ mounts: [Self]) throws {
        let dir = try Registration.cache(domainID)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try JSONEncoder().encode(mounts).write(to: dir.appendingPathComponent("workspaces.json"), options: .atomic)
    }
}

// The extension and Editor run in different processes. Share only a coarse
// status in the per-device group directory, never an error payload or token.
enum ProviderStatus: UInt8 {
    case connected = 0, attention = 1, offline = 2, denied = 3

    static func read(in directory: URL) -> Self {
        let url = directory.appendingPathComponent("connection-state")
        guard let value = (try? Data(contentsOf: url))?.first else { return .connected }
        return Self(rawValue: value) ?? .attention
    }

    func record(in directory: URL) {
        guard Self.read(in: directory) != self else { return }
        try? Data([rawValue]).write(to: directory.appendingPathComponent("connection-state"), options: .atomic)
    }
}
