import FileProvider

@objc(ClassyProvider)
final class ClassyProvider: NSObject, NSFileProviderReplicatedExtension {
    let bridge: Bridge

    required init(domain: NSFileProviderDomain) {
        bridge = Bridge(domain)
        super.init()
    }

    func invalidate() { bridge.invalidate() }

    private func perform<T>(_ queue: OperationQueue, _ body: @escaping () throws -> T, completion: @escaping (Result<T,Error>) -> Void) -> Progress {
        let progress = Progress(totalUnitCount: 1)
        queue.addOperation {
            let result = Result {
                guard !progress.isCancelled else { throw CocoaError(.userCancelled) }
                return try body()
            }
            progress.completedUnitCount = 1
            completion(result)
        }
        return progress
    }

    func item(for identifier: Identifier, request: NSFileProviderRequest,
              completionHandler: @escaping (NSFileProviderItem?, Error?) -> Void) -> Progress {
        perform(bridge.queue, { [bridge] in
            let snapshot = try bridge.list()
            let row = try snapshot.entry(identifier)
            return DriveItem(row, offline: snapshot.offline)
        }) { result in
            switch result {
            case .success(let item): completionHandler(item, nil)
            case .failure(let error): completionHandler(nil, error)
            }
        }
    }

    func fetchContents(for id: Identifier, version: NSFileProviderItemVersion?, request: NSFileProviderRequest,
                       completionHandler: @escaping (URL?, NSFileProviderItem?, Error?) -> Void) -> Progress {
        perform(bridge.transfers, { [bridge] in
            guard let manager = NSFileProviderManager(for: bridge.domain) else { throw NSFileProviderError(.serverUnreachable) }
            let url = try manager.temporaryDirectoryURL().appendingPathComponent(UUID().uuidString)
            do {
                var input = ["op":"read", "id":id.rawValue, "path":url.path]
                if let version { input["version"] = String(decoding: version.contentVersion, as: UTF8.self) }
                let (response, offline) = try bridge.call(input)
                guard let row = response.item, row.identifier == id else { throw NSFileProviderError(.noSuchItem) }
                return (url, DriveItem(row, offline: offline))
            } catch {
                try? FileManager.default.removeItem(at: url)
                throw error
            }
        }) { result in
            switch result {
            case .success(let pair): completionHandler(pair.0, pair.1, nil)
            case .failure(let error): completionHandler(nil, nil, error)
            }
        }
    }

    func createItem(basedOn item: NSFileProviderItem, fields: NSFileProviderItemFields, contents: URL?,
                    options: NSFileProviderCreateItemOptions, request: NSFileProviderRequest,
                    completionHandler: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void) -> Progress {
        perform(bridge.transfers, { [bridge] in
            let request = try DriveItem.creation(item, contents: contents, options: options)
            // The device root can be a subfolder. Resolve that scope before the first create.
            _ = try bridge.list().entry(item.parentItemIdentifier)
            let (response, offline) = try bridge.call(request)
            guard let row = response.item else { throw NSFileProviderError(.serverUnreachable) }
            bridge.changed()
            return (DriveItem(row, offline: offline), response.merged == true)
        }) { result in
            switch result {
            case .success(let pair): completionHandler(pair.0, [], pair.1, nil)
            case .failure(let error): completionHandler(nil, [], false, error)
            }
        }
    }

    func modifyItem(_ item: NSFileProviderItem, baseVersion: NSFileProviderItemVersion, changedFields: NSFileProviderItemFields,
                    contents: URL?, options: NSFileProviderModifyItemOptions, request: NSFileProviderRequest,
                    completionHandler: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void) -> Progress {
        perform(bridge.transfers, { [bridge] in
            guard !changedFields.contains(.filename), !changedFields.contains(.parentItemIdentifier) else { throw CocoaError(.fileWriteNoPermission) }
            if !changedFields.contains(.contents) {
                let current = try bridge.list()
                return (DriveItem(try current.entry(item.itemIdentifier), offline: current.offline), false)
            }
            guard let contents else { throw CocoaError(.fileWriteNoPermission) }
            let (response, offline) = try bridge.call(["op":"write", "id":item.itemIdentifier.rawValue, "path":contents.path,
                                                        "version":String(decoding: baseVersion.contentVersion, as: UTF8.self)])
            guard let row = response.item, row.identifier == item.itemIdentifier else { throw NSFileProviderError(.noSuchItem) }
            bridge.changed()
            return (DriveItem(row, offline: offline), response.merged == true)
        }) { result in
            switch result {
            case .success(let pair): completionHandler(pair.0, [], pair.1, nil)
            case .failure(let error): completionHandler(nil, changedFields, false, error)
            }
        }
    }

    func deleteItem(identifier: Identifier, baseVersion: NSFileProviderItemVersion, options: NSFileProviderDeleteItemOptions,
                    request: NSFileProviderRequest, completionHandler: @escaping (Error?) -> Void) -> Progress {
        completionHandler(CocoaError(.fileWriteNoPermission))
        return Progress()
    }

    func enumerator(for container: Identifier, request: NSFileProviderRequest) throws -> NSFileProviderEnumerator {
        Enumerator(bridge, container)
    }
}

final class Enumerator: NSObject, NSFileProviderEnumerator {
    let bridge: Bridge
    let parent: Identifier
    init(_ bridge: Bridge, _ parent: Identifier) {
        self.bridge = bridge
        self.parent = parent
    }
    private let lock = NSLock()
    private var valid = true
    private var pageRows: ([Entry], Bool)?
    func invalidate() {
        lock.withLock {
            valid = false
            pageRows = nil
        }
    }

    // A full listing and its anchor must both include every requested workspace.
    private func fullSnapshot() throws -> Snapshot {
        let snapshot = try bridge.list()
        try snapshot.checkAvailable(parent)
        return snapshot
    }

    func enumerateItems(for observer: NSFileProviderEnumerationObserver, startingAt page: NSFileProviderPage) {
        bridge.queue.addOperation { [self] in
            do {
                let start = try pageOffset(page)
                let (visible, offline): ([Entry], Bool)
                if start == 0 {
                    let snapshot = try fullSnapshot()
                    (visible, offline) = (snapshot.visible(parent), snapshot.offline)
                } else {
                    guard let rows = lock.withLock({ pageRows }) else { throw NSFileProviderError(.pageExpired) }
                    (visible, offline) = rows
                }
                guard (0...visible.count).contains(start) else { throw NSFileProviderError(.pageExpired) }
                let end = min(start + 250, visible.count)
                try lock.withLock {
                    guard valid else { throw CocoaError(.userCancelled) }
                    pageRows = end < visible.count ? (visible, offline) : nil
                }
                observer.didEnumerate(visible[start..<end].map { DriveItem($0, offline: offline) })
                observer.finishEnumerating(upTo: end < visible.count ? NSFileProviderPage(Data(String(end).utf8)) : nil)
            } catch { observer.finishEnumeratingWithError(error) }
        }
    }

    func enumerateChanges(for observer: NSFileProviderChangeObserver, from anchor: NSFileProviderSyncAnchor) {
        bridge.queue.addOperation { [self] in
            do {
                let dir = try bridge.directory
                guard let prior = try? JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: snapshotFile(dir, anchor))) else {
                    throw NSFileProviderError(.syncAnchorExpired)
                }
                let next = try bridge.list(refresh: true).preservingUnavailable(from: prior)
                // A working-set delta retains missing rows from its prior anchor.
                if parent != .workingSet { try next.checkAvailable(parent) }
                guard lock.withLock({ valid }) else { throw CocoaError(.userCancelled) }
                let (updates, deleted) = next.changes(from: prior, in: parent)
                if !updates.isEmpty { observer.didUpdate(updates) }
                if !deleted.isEmpty { observer.didDeleteItems(withIdentifiers: deleted) }
                observer.finishEnumeratingChanges(upTo: try next.save(in: dir), moreComing: false)
            } catch { observer.finishEnumeratingWithError(error) }
        }
    }

    func currentSyncAnchor(completionHandler: @escaping (NSFileProviderSyncAnchor?) -> Void) {
        bridge.queue.addOperation { [self] in completionHandler(try? fullSnapshot().save(in: bridge.directory)) }
    }
}
