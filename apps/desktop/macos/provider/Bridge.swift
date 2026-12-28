import FileProvider

struct Response: Decodable {
    let items: [Entry]?
    let item: Entry?
    let merged: Bool?
    let error, code: String?
    var offline: Bool? = nil
}

final class Bridge {
    let domain: NSFileProviderDomain
    let queue = OperationQueue()
    let transfers = OperationQueue()
    private var recent: (Snapshot, Date, [WorkspaceMount]?)?
    private let lock = NSCondition()
    private var loading = false
    private var generation = 0
    private var invalid = false

    func invalidate() {
        lock.withLock { invalid = true }
    }

    func checkActive() throws {
        if lock.withLock({ invalid }) { throw CocoaError(.userCancelled) }
    }

    init(_ domain: NSFileProviderDomain) {
        self.domain = domain
        queue.maxConcurrentOperationCount = 2
        transfers.maxConcurrentOperationCount = 2
    }

    private var shared: Bool { domain.identifier.rawValue == WorkspaceMount.domainID }

    var directory: URL { get throws { try directory(for: domain.identifier.rawValue) } }

    private func directory(for device: String) throws -> URL {
        let dir = try Registration.cache(device)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return dir
    }

    func call(_ input: [String:String]) throws -> (Response, Bool) {
        if !shared { return try request(input) }
        // Creation IDs are provisional IDs issued by Finder. Only the parent
        // determines the destination. Reads and edits use permanent scoped IDs.
        let creating = input["op"] == "create"
        let key = creating ? "parent" : "id"
        guard let target = input[key], target != "root" else { throw CocoaError(.fileWriteNoPermission) }
        let (mount, raw) = try WorkspaceMount.resolve(target, in: WorkspaceMount.load())
        guard !mount.paused else { throw NSFileProviderError(.cannotSynchronize) }
        guard creating || raw != "root" else { throw CocoaError(.fileWriteNoPermission) }
        var scoped = input
        scoped[key] = raw
        let (reply, _) = try request(scoped, mount: mount)
        return (Response(items: nil, item: reply.item.map(mount.entry), merged: reply.merged, error: nil, code: nil), mount.offline)
    }

    private func request(_ input: [String:String], mount: WorkspaceMount? = nil) throws -> (Response, Bool) {
        try checkActive()
        let device = mount?.device ?? domain.identifier.rawValue
        let directory = try directory(for: device)
        let auth = NSFileProviderError(mount == nil ? .notAuthenticated : .cannotSynchronize)
        guard let registration = try? Registration.read(device) else {
            ProviderStatus.denied.record(in: directory)
            throw auth
        }
        let payload = try JSONEncoder().encode(input.merging(["token": registration.token]) { _, token in token })
        guard let url = URL(string: registration.origin)?.appendingPathComponent("api/sync"),
              let result = classy_provider(directory.path, url.absoluteString, String(decoding: payload, as: UTF8.self)) else {
            ProviderStatus.offline.record(in: directory)
            throw NSFileProviderError(.serverUnreachable)
        }
        defer { classy_free(result) }
        let reply = try JSONDecoder().decode(Response.self, from: Data(bytes: result, count: strlen(result)))
        if reply.code == "auth" {
            ProviderStatus.denied.record(in: directory)
        } else if reply.code == "connection" || (input["op"] == "list" && reply.offline == true) {
            ProviderStatus.offline.record(in: directory)
        } else if input["op"] == "list" {
            let state: ProviderStatus = reply.error == nil ? .connected : .attention
            state.record(in: directory)
        }
        if input["op"] == "create", let id = input["id"], let name = input["name"] {
            if reply.error == nil {
                try? SyncIssue.record(id, in: directory, issue: nil)
            } else if reply.code == "rejected", let reason = reply.error {
                var parts = [name]
                var parent = input["parent"].map { mount?.scoped($0) ?? $0 }
                let snapshot = lock.withLock { recent?.0 }
                var seen = Set<String>()
                while let next = parent, next != "root", next != mount?.root.rawValue, seen.insert(next).inserted,
                      let entry = try? snapshot?.entry(Identifier(next)) {
                    parts.append(entry.name)
                    parent = entry.parent
                }
                let issue = SyncIssue(path: parts.reversed().joined(separator: "/"), reason: reason, identifier: id)
                try? SyncIssue.record(id, in: directory, issue: issue)
                throw NSFileProviderError(.cannotSynchronize)
            }
        }
        if reply.error != nil {
            switch reply.code {
            case "auth": throw auth
            case "paused": throw NSFileProviderError(.cannotSynchronize)
            case "missing": throw NSFileProviderError(.noSuchItem)
            case "version": throw NSFileProviderError(.versionNoLongerAvailable)
            case "conflict":
                if input["op"] == "create", let parent = input["parent"], let name = input["name"] {
                    let parent = mount?.scoped(parent) ?? parent
                    let snapshot = try list(refresh: true)
                    if let existing = snapshot.rows.first(where: { $0.parent == parent && $0.name.caseInsensitiveCompare(name) == .orderedSame }) {
                        throw NSError.fileProviderErrorForCollision(with: DriveItem(existing, offline: registration.offline))
                    }
                }
                throw CocoaError(.fileWriteFileExists)
            case "invalid": throw CocoaError(.fileWriteNoPermission)
            default: throw NSFileProviderError(.serverUnreachable)
            }
        }
        return (reply, registration.offline)
    }

    func list(refresh: Bool = false) throws -> Snapshot {
        let mounts = shared ? try WorkspaceMount.load() : nil
        lock.lock()
        var waited = false
        while loading { waited = true; lock.wait() }
        if (!refresh || waited), let (snapshot, date, index) = recent, index == mounts, date.timeIntervalSinceNow > -1, !invalid {
            lock.unlock()
            return snapshot
        }
        loading = true
        let started = generation
        lock.unlock()
        defer {
            lock.withLock {
                loading = false
                lock.broadcast()
            }
        }
        let snapshot: Snapshot
        if let mounts {
            var rows = [Entry]()
            var unavailable = Set<String>()
            for mount in mounts {
                try checkActive()
                rows.append(mount.folder)
                do {
                    let (reply, _) = try request(["op": mount.paused ? "cached" : "list"], mount: mount)
                    guard let items = reply.items else { throw NSFileProviderError(.serverUnreachable) }
                    rows.append(contentsOf: items.map(mount.entry))
                } catch {
                    unavailable.insert(mount.device)
                }
            }
            // The host may have disconnected or paused a workspace during an HTTP request.
            guard try WorkspaceMount.load() == mounts else { throw NSFileProviderError(.serverUnreachable) }
            snapshot = Snapshot(rows: rows, offline: false, shared: true, unavailable: unavailable)
        } else {
            let (reply, offline) = try call(["op":"list"])
            guard let rows = reply.items else { throw NSFileProviderError(.serverUnreachable) }
            snapshot = Snapshot(rows: rows, offline: offline)
        }
        try checkActive()
        lock.withLock { if generation == started { recent = (snapshot, Date(), mounts) } }
        return snapshot
    }

    func changed() {
        lock.withLock {
            recent = nil
            generation += 1
        }
        NSFileProviderManager(for: domain)?.signalEnumerator(for: .workingSet) { _ in }
    }
}
