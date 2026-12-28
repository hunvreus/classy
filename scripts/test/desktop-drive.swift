import FileProvider

@main
struct DriveTest {
    static func main() throws {
        let folder = Entry(id: "f", parent: "root", name: "Team", kind: "folder", version: "1", size: 0)
        let note = Entry(id: "n", parent: "f", name: "Plan.md", kind: "note", version: "v1", size: 10)
        let file = Entry(id: "a", parent: "root", name: "A.png", kind: "file", version: "2", size: 21)
        let initial = Snapshot(rows: [folder, note, file], offline: false)
        precondition(initial.visible(.rootContainer) == [folder, file])
        precondition(initial.visible(.workingSet) == initial.rows)
        precondition(initial.visible(folder.identifier) == [note])
        let item = DriveItem(note, offline: false)
        precondition(item.contentPolicy == .downloadLazily)
        precondition(item.capabilities.contains(.allowsWriting))
        precondition(!item.capabilities.contains(.allowsDeleting))
        precondition(item.parentItemIdentifier == folder.identifier)
        precondition(DriveItem(folder, offline: true).capabilities.contains(.allowsAddingSubItems))
        let offline = Snapshot(rows: initial.rows, offline: true).changes(from: initial, in: .workingSet).0
        precondition(offline.count == 3 && offline.allSatisfy { $0.contentPolicy == .downloadEagerlyAndKeepDownloaded })
        precondition(offline[1].itemVersion.contentVersion == item.itemVersion.contentVersion)
        precondition(offline[1].itemVersion.metadataVersion != item.itemVersion.metadataVersion)

        let one = try WorkspaceMount.adding("a", label: " .Studio ", offline: true, to: [])
        var both = try WorkspaceMount.adding("b", label: "studio", offline: false, to: one)
        precondition(both.map(\.name) == ["Studio", "studio (2)"])
        let shared = Snapshot(rows: both.flatMap { [$0.folder, $0.entry(folder), $0.entry(note)] }, offline: false, shared: true)
        let sharedRoot = try shared.entry(.rootContainer)
        precondition(!DriveItem(sharedRoot, offline: false).capabilities.contains(.allowsAddingSubItems))
        precondition(shared.visible(.rootContainer).map(\.id) == ["a:root", "b:root"])
        precondition(shared.visible(both[1].root).map(\.id) == ["b:f"])
        let a = try shared.entry(.init("a:n"))
        let b = try shared.entry(.init("b:n"))
        precondition(a.parent == "a:f" && b.parent == "b:f")
        precondition(DriveItem(a, offline: false).contentPolicy == .downloadEagerlyAndKeepDownloaded)
        precondition(DriveItem(b, offline: false).contentPolicy == .downloadLazily)
        let (target, raw) = try WorkspaceMount.resolve("b:some:raw", in: both)
        precondition(target == both[1] && raw == "some:raw")
        for other in ["root", "b:", "gone:n"] {
            precondition((try? WorkspaceMount.resolve(other, in: both)) == nil)
        }
        both[0].paused = true
        let paused = Snapshot(rows: both.flatMap { [$0.folder, $0.entry(folder), $0.entry(note)] }, offline: false, shared: true)
        let modified = paused.changes(from: shared, in: .workingSet)
        precondition(modified.1.isEmpty && modified.0.map(\.entry.id) == ["a:root", "a:f", "a:n"])
        precondition(modified.0.allSatisfy { !$0.capabilities.contains(.allowsWriting) && !$0.capabilities.contains(.allowsAddingSubItems) })
        let partial = Snapshot(rows: [both[0].folder, both[1].folder, both[1].entry(folder)], offline: false,
                               shared: true, unavailable: ["a"])
        guard (try? partial.checkAvailable(.workingSet)) == nil else {
            print("Incomplete working set was accepted as a full snapshot")
            exit(1)
        }
        try partial.checkAvailable(.rootContainer)
        try partial.checkAvailable(both[1].root)
        precondition((try? partial.checkAvailable(both[0].root)) == nil)
        let missing = partial.preservingUnavailable(from: shared)
        precondition(missing.changes(from: shared, in: .workingSet).1 == [Identifier("b:n")])
        precondition((try? missing.entry(.init("a:f"))) == nil)
        let restored = try WorkspaceMount.adding("a", label: "ignored", offline: false, to: both)
        precondition(!restored[0].paused && !restored[0].offline && restored[0].name == "Studio" && restored[1] == both[1])

        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let source = root.appendingPathComponent("source")
        try Data("Markdown".utf8).write(to: source)
        let request = try DriveItem.creation(item, contents: source, options: [])
        precondition(request["id"] == "n" && request["name"] == "Plan.md" && request["parent"] == "f")
        precondition((try? DriveItem.creation(item, contents: source, options: .mayAlreadyExist)) == nil)
        precondition((try? DriveItem.creation(DriveItem(file, offline: false), contents: source, options: [])) != nil)
        let alias = root.appendingPathComponent("link")
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: source)
        precondition((try? DriveItem.creation(item, contents: alias, options: [])) == nil)
        try FileManager.default.removeItem(at: alias)
        try FileManager.default.removeItem(at: source)
        precondition((try? pageOffset(NSFileProviderPage(NSFileProviderPage.initialPageSortedByName as Data))) == 0)
        precondition((try? pageOffset(NSFileProviderPage(Data("250".utf8)))) == 250)
        precondition((try? pageOffset(NSFileProviderPage(Data("garbage".utf8)))) == nil)
        precondition(ProviderStatus.read(in: root) == .connected)
        for state in [ProviderStatus.offline, .attention, .denied, .connected] {
            state.record(in: root)
            precondition(ProviderStatus.read(in: root) == state)
        }
        let anchor = try initial.save(in: root)
        let old = try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: snapshotFile(root, anchor)))
        let next = try old.save(in: root)
        precondition(next == anchor)
        let prior = try old.entry(note.identifier)
        precondition(prior == note)
        let moved = Entry(id: "n", parent: "root", name: "Plan.md", kind: "note", version: "v2", size: 18)
        let listing = Snapshot(rows: [folder, moved], offline: false)
        let (updates, deleted) = listing.changes(from: old, in: .workingSet)
        precondition(updates.map(\.entry) == [moved] && deleted == [file.identifier])
        precondition(listing.changes(from: old, in: folder.identifier).1 == [note.identifier])
        for i in 0..<7 {
            let row = Entry(id: String(i), parent: "root", name: "x", kind: "file", version: "1", size: 0)
            _ = try Snapshot(rows: [row], offline: false).save(in: root)
        }
        let retained = try FileManager.default.contentsOfDirectory(atPath: root.path)
        precondition(retained.contains("connection-state"))
        precondition(retained.filter { $0 != "connection-state" }.count == 4)
        precondition((try? Registration.query("unsigned-test")) == nil)
        print("Drive content policies, capabilities, enumeration, change anchors and unsigned preflight passed")
    }
}
