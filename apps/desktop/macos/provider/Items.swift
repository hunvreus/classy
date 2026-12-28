import FileProvider
import UniformTypeIdentifiers
import CryptoKit

typealias Identifier = NSFileProviderItemIdentifier

struct Entry: Codable, Equatable {
    let id, parent, name, kind, version: String
    let size: Int64
    var pinned: Bool?
    var paused: Bool?

    static let shared = Entry(id: "root", parent: "root", name: "Classy", kind: "folder", version: "1", size: 0)
    static let root = Entry(id: "root", parent: "root", name: "Classy Drive", kind: "folder", version: "1", size: 0)

    var identifier: Identifier { id == "root" ? .rootContainer : Identifier(id) }
}

extension WorkspaceMount {
    var folder: Entry {
        Entry(id: scoped("root"), parent: "root", name: name, kind: "folder", version: "1", size: 0,
              pinned: offline, paused: paused)
    }

    func entry(_ row: Entry) -> Entry {
        Entry(id: scoped(row.id), parent: scoped(row.parent), name: row.name, kind: row.kind,
              version: row.version, size: row.size, pinned: offline, paused: paused)
    }
}

final class DriveItem: NSObject, NSFileProviderItem {
    let entry: Entry
    let offline: Bool

    init(_ entry: Entry, offline: Bool) {
        self.entry = entry
        self.offline = entry.pinned ?? offline
    }
    static func creation(_ item: NSFileProviderItem, contents: URL?, options: NSFileProviderCreateItemOptions) throws -> [String:String] {
        let name = item.filename
        guard options.isEmpty, let contents, contents.isFileURL,
              !name.hasPrefix("."), !name.hasPrefix("~"), !name.contains("/"), !name.contains(":"),
              !name.hasSuffix("~"), !["tmp","swp","part","crdownload"].contains((name as NSString).pathExtension.lowercased()),
              item.contentType?.conforms(to: .folder) != true,
              item.contentType?.conforms(to: .symbolicLink) != true else {
            throw NSFileProviderError(.excludedFromSync)
        }
        let info = try FileManager.default.attributesOfItem(atPath: contents.path)
        guard info[.type] as? FileAttributeType == .typeRegular, info[.referenceCount] as? Int == 1 else {
            throw NSFileProviderError(.excludedFromSync)
        }
        // File Provider reuses this provisional identifier on replay. Only the server assigns the permanent ID.
        return ["op":"create", "id":item.itemIdentifier.rawValue, "name":name, "path":contents.path,
                "parent":item.parentItemIdentifier == .rootContainer ? "root" : item.parentItemIdentifier.rawValue]
    }

    var itemIdentifier: Identifier { entry.identifier }
    var parentItemIdentifier: Identifier { entry.parent == "root" ? .rootContainer : Identifier(entry.parent) }
    var filename: String { entry.name }
    var contentType: UTType {
        if entry.kind == "folder" { return .folder }
        return UTType(filenameExtension: (filename as NSString).pathExtension) ?? .data
    }
    var documentSize: NSNumber? { entry.kind == "folder" ? nil : NSNumber(value: entry.size) }
    var capabilities: NSFileProviderItemCapabilities {
        if entry == .shared { return [.allowsContentEnumerating] }
        if entry.paused == true { return entry.kind == "folder" ? [.allowsContentEnumerating] : [.allowsReading] }
        return entry.kind == "folder" ? [.allowsContentEnumerating, .allowsAddingSubItems] : [.allowsReading, .allowsWriting]
    }
    var contentPolicy: NSFileProviderContentPolicy {
        offline ? .downloadEagerlyAndKeepDownloaded : .downloadLazily
    }
    var itemVersion: NSFileProviderItemVersion {
        let metadata = [entry.parent, entry.name, String(offline), String(entry.paused == true)].joined(separator: "\0")
        return NSFileProviderItemVersion(contentVersion: Data(entry.version.utf8), metadataVersion: Data(SHA256.hash(data: Data(metadata.utf8))))
    }
}

struct Snapshot: Codable {
    private enum CodingKeys: CodingKey { case rows, offline, shared }
    private static let diskLock = NSLock()
    private let byID: [String:Int]
    private let children: [String:[Int]]
    let rows: [Entry]
    let offline: Bool

    let shared: Bool
    // An unreachable workspace must never appear as a mass deletion to Finder.
    private(set) var unavailable = Set<String>()

    init(rows: [Entry], offline: Bool, shared: Bool = false, unavailable: Set<String> = []) {
        self.shared = shared
        self.unavailable = unavailable
        self.rows = rows
        self.offline = offline
        byID = Dictionary(rows.indices.map { (rows[$0].id, $0) }, uniquingKeysWith: { first, _ in first })
        children = Dictionary(grouping: rows.indices) { rows[$0].parent }
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        self.init(rows: try values.decode([Entry].self, forKey: .rows), offline: try values.decode(Bool.self, forKey: .offline),
                  shared: try values.decodeIfPresent(Bool.self, forKey: .shared) ?? false)
    }

    func preservingUnavailable(from prior: Self) -> Self {
        if unavailable.isEmpty { return self }
        let kept = prior.rows.filter { row in
            row.parent != "root" && unavailable.contains(String(row.id.prefix { $0 != ":" }))
        }
        return Self(rows: rows + kept, offline: offline, shared: shared, unavailable: unavailable)
    }

    func checkAvailable(_ id: Identifier) throws {
        if !unavailable.isEmpty && (id == .workingSet || unavailable.contains(String(id.rawValue.prefix { $0 != ":" }))) {
            throw NSFileProviderError(.serverUnreachable)
        }
    }

    func entry(_ id: Identifier) throws -> Entry {
        if id == .rootContainer { return shared ? .shared : .root }
        try checkAvailable(id)
        guard let index = byID[id.rawValue] else { throw NSFileProviderError(.noSuchItem) }
        return rows[index]
    }

    func visible(_ parent: Identifier) -> [Entry] {
        if parent == .workingSet { return rows }
        let key = parent == .rootContainer ? "root" : parent.rawValue
        return children[key, default: []].map { rows[$0] }
    }

    func changes(from previous: Self, in parent: Identifier) -> ([DriveItem], [Identifier]) {
        var old = Dictionary(previous.visible(parent).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let changed = visible(parent).compactMap { entry -> DriveItem? in
            let prior = old.removeValue(forKey: entry.id)
            return prior == entry && offline == previous.offline ? nil : DriveItem(entry, offline: offline)
        }
        return (changed, old.values.map(\.identifier))
    }

    func save(in directory: URL) throws -> NSFileProviderSyncAnchor {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let bytes = try encoder.encode(self)
        let anchor = NSFileProviderSyncAnchor(Data(SHA256.hash(data: bytes)))
        let path = snapshotFile(directory, anchor)
        Self.diskLock.lock()
        defer { Self.diskLock.unlock() }
        if FileManager.default.fileExists(atPath: path.path) {
            try FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: path.path)
        } else {
            try bytes.write(to: path, options: .atomic)
            let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.contentModificationDateKey])
                .filter { $0.pathExtension == "snapshot" && $0.lastPathComponent != path.lastPathComponent }
            let dated = try files.map { ($0, try $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate ?? .distantPast) }
            for (file, _) in dated.sorted(by: { $0.1 > $1.1 }).dropFirst(3) { try? FileManager.default.removeItem(at: file) }
        }
        return anchor
    }
}

func snapshotFile(_ directory: URL, _ anchor: NSFileProviderSyncAnchor) -> URL {
    directory.appendingPathComponent(anchor.rawValue.map { String(format: "%02x", $0) }.joined() + ".snapshot")
}


func pageOffset(_ page: NSFileProviderPage) throws -> Int {
    if page.rawValue == NSFileProviderPage.initialPageSortedByName as Data ||
       page.rawValue == NSFileProviderPage.initialPageSortedByDate as Data { return 0 }
    guard let index = Int(String(decoding: page.rawValue, as: UTF8.self)), index > 0 else {
        throw NSFileProviderError(.pageExpired)
    }
    return index
}
