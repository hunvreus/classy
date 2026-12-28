import AppKit
import FileProvider
import Security
import os

enum DriveHost {
    static let available: Bool = {
        guard let plugins = Bundle.main.builtInPlugInsURL,
              FileManager.default.fileExists(atPath: plugins.appendingPathComponent("ClassyDrive.appex").path),
              let group = Bundle.main.object(forInfoDictionaryKey: "ClassyKeychainGroup") as? String,
              !group.isEmpty, let task = SecTaskCreateFromSelf(nil)
        else { return false }
        func hasGroup(_ key: String) -> Bool {
            let groups = SecTaskCopyValueForEntitlement(task, key as CFString, nil) as? [String]
            return groups?.contains(group) == true
        }
        return hasGroup("com.apple.security.application-groups") && hasGroup("keychain-access-groups")
    }()

    static func perform(_ op: String, device: String, origin: String = "", token: String = "", label: String = "", keepCredential: Bool = false) async throws {
        #if TAURI
        // Leave existing per-device domains and their dirty files in place until disconnected.
        let registered = try await NSFileProviderManager.domains()
        if !registered.contains(where: { $0.identifier.rawValue == device }) {
            return try await workspace(op, device: device, origin: origin, token: token, label: label,
                                       registered: registered.contains { $0.identifier.rawValue == WorkspaceMount.domainID })
        }
        #endif
        let suffix = label.replacingOccurrences(of: "/", with: "–").replacingOccurrences(of: ":", with: "–")
        let domain = NSFileProviderDomain(identifier: .init(device), displayName: suffix.isEmpty ? "Classy Drive" : "Classy Drive – " + suffix)
        try Task.checkCancellation()
        _ = try Registration.query(device)
        var exists = false
        if ["onDemand", "offline", "remove", "pause"].contains(op) {
            exists = try await NSFileProviderManager.domains().contains { $0.identifier == domain.identifier }
        }
        try Task.checkCancellation()
        if op == "pause" && !exists { return }
        if op == "remove" {
            if exists, let recovery = try await NSFileProviderManager.remove(domain, mode: .preserveDirtyUserData) {
                _ = await MainActor.run { NSWorkspace.shared.open(recovery) }
            }
            // Swift retains its only credential until the server confirms revocation.
            if !keepCredential { try Registration.delete(device) }
            let cache = try Registration.cache(device)
            if FileManager.default.fileExists(atPath: cache.path) {
                try FileManager.default.removeItem(at: cache)
            }
            return
        }
        if op == "onDemand" || op == "offline" {
            try Registration(origin: origin, token: token, offline: op == "offline").save(device)
            if !exists {
                do { try await NSFileProviderManager.add(domain) }
                catch {
                    #if TAURI
                    // Remove the shared copy. The preview owns its private credential.
                    try? Registration.delete(device)
                    #endif
                    throw error
                }
            }
        }
        try Task.checkCancellation()
        guard let manager = NSFileProviderManager(for: domain) else { throw CocoaError(.featureUnsupported) }
        switch op {
        case "open":
            let url = try await manager.getUserVisibleURL(for: .rootContainer)
            try Task.checkCancellation()
            guard await MainActor.run(body: { NSWorkspace.shared.open(url) }) else { throw CocoaError(.fileReadUnknown) }
        case "pause": try await manager.disconnect(reason: "Paused in Classy", options: [])
        case "onDemand", "offline":
            if exists { try await manager.reconnect() }
            try Task.checkCancellation()
            try await manager.signalEnumerator(for: .workingSet)
        case "retry":
            try await manager.signalErrorResolved(NSFileProviderError(.cannotSynchronize))
        case "refresh": try await manager.signalEnumerator(for: .workingSet)
        default: throw CocoaError(.featureUnsupported)
        }
    }
}

#if TAURI
extension DriveHost {
    private static func workspace(_ op: String, device: String, origin: String, token: String, label: String, registered: Bool) async throws {
        try Task.checkCancellation()
        let domain = NSFileProviderDomain(identifier: .init(WorkspaceMount.domainID), displayName: "Classy")
        let previous = try WorkspaceMount.load()
        let current = previous.first { $0.device == device }
        var next = previous

        switch op {
        case "onDemand", "offline":
            next = try WorkspaceMount.adding(device, label: label, offline: op == "offline", to: previous)
            try Registration(origin: origin, token: token, offline: op == "offline").save(device)
        case "pause":
            guard let index = next.firstIndex(where: { $0.device == device }) else { return }
            next[index].paused = true
        case "remove":
            next.removeAll { $0.device == device }
            if registered, let current {
                if next.isEmpty {
                    if let recovery = try await NSFileProviderManager.remove(domain, mode: .preserveDirtyUserData) {
                        _ = await MainActor.run { NSWorkspace.shared.open(recovery) }
                    }
                } else {
                    guard let manager = NSFileProviderManager(for: domain) else { throw CocoaError(.featureUnsupported) }
                    // Removing one workspace cannot use domain-wide dirty-file recovery.
                    // Refuse removal while Finder has unacknowledged writes in its subtree.
                    try await manager.waitForChanges(below: current.root)
                    try Task.checkCancellation()
                }
            }
        default:
            guard registered, let current, let manager = NSFileProviderManager(for: domain) else {
                throw CocoaError(.featureUnsupported)
            }
            switch op {
            case "open":
                let url = try await manager.getUserVisibleURL(for: current.root)
                try Task.checkCancellation()
                guard await MainActor.run(body: { NSWorkspace.shared.open(url) }) else { throw CocoaError(.fileReadUnknown) }
            case "refresh": try await manager.signalEnumerator(for: .workingSet)
            case "retry": try await manager.signalErrorResolved(NSFileProviderError(.cannotSynchronize))
            default: throw CocoaError(.featureUnsupported)
            }
            return
        }

        do {
            if next != previous { try WorkspaceMount.save(next) }
            if !registered && op != "remove" {
                try await NSFileProviderManager.add(domain)
            } else if registered && !next.isEmpty {
                guard let manager = NSFileProviderManager(for: domain) else { throw CocoaError(.featureUnsupported) }
                if current?.paused == true && (op == "onDemand" || op == "offline") {
                    try await manager.signalErrorResolved(NSFileProviderError(.cannotSynchronize))
                }
                try await manager.signalEnumerator(for: .workingSet)
                if next != previous { try await manager.signalEnumerator(for: .rootContainer) }
            }
        } catch {
            if next != previous { try? WorkspaceMount.save(previous) }
            if current == nil && op != "remove" { try? Registration.delete(device) }
            throw error
        }

        if op == "remove" {
            try Registration.delete(device)
            if let cache = try? Registration.cache(device) { try? FileManager.default.removeItem(at: cache) }
            if next.isEmpty, let cache = try? Registration.cache(WorkspaceMount.domainID) {
                try? FileManager.default.removeItem(at: cache)
            }
        }
    }
}

@_cdecl("classy_observe_wake")
func observeDriveWake(_ callback: @escaping @convention(c) () -> Void) {
    // Installed once at startup for the lifetime of the preview app.
    _ = NSWorkspace.shared.notificationCenter.addObserver(
        forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
    ) { _ in callback() }
}

@_cdecl("classy_drive_status")
func driveStatus(_ pointer: UnsafePointer<CChar>) -> Int32 {
    let device = String(cString: pointer)
    guard let url = try? Registration.cache(device) else { return Int32(ProviderStatus.denied.rawValue) }
    let state = ProviderStatus.read(in: url)
    if state != .denied && !SyncIssue.load(device: device, folder: nil).isEmpty {
        return Int32(ProviderStatus.attention.rawValue)
    }
    return Int32(state.rawValue)
}

@_cdecl("classy_drive_available")
public func classyDriveAvailable() -> Int32 {
    DriveHost.available ? 1 : 0
}

// Called from a blocking worker. File Provider can dispatch completion onto the main thread.
@_cdecl("classy_drive")
public func classyDrive(_ op: UnsafePointer<CChar>, _ device: UnsafePointer<CChar>,
                        _ origin: UnsafePointer<CChar>, _ token: UnsafePointer<CChar>, _ label: UnsafePointer<CChar>) -> Int32 {
    guard !Thread.isMainThread else { return 1 }
    let args = [op, device, origin, token, label].map { String(cString: $0) }
    let done = DispatchSemaphore(value: 0)
    let status = OSAllocatedUnfairLock(initialState: Int32(1))
    let task = Task.detached {
        defer { done.signal() }
        do {
            try await DriveHost.perform(args[0], device: args[1], origin: args[2], token: args[3], label: args[4])
            status.withLock { $0 = 0 }
        } catch let error as NSFileProviderError where error.code == .cannotSynchronize {
            status.withLock { $0 = 5 }
        } catch let error as CocoaError {
            switch error.code {
            case .featureUnsupported: status.withLock { $0 = 2 }
            case .fileReadNoPermission, .fileWriteNoPermission: status.withLock { $0 = 3 }
            default: break
            }
        } catch {}
    }
    if done.wait(timeout: .now() + 60) == .timedOut {
        task.cancel()
        // Allow pending Finder callbacks to settle before the host attempts rollback.
        guard done.wait(timeout: .now() + 5) == .success else { return 4 }
    }
    return status.withLock { $0 }
}
#endif
