import Foundation
import Security

enum Failure: LocalizedError {
    case message(String)
    case attention(String)
    var errorDescription: String? {
        switch self { case .message(let detail), .attention(let detail): return detail }
    }
}

enum SyncAction: Sendable {
    case resolve(String)
    case publish(URL)
    case restore(String)
}

enum StorageMode: String, Codable, CaseIterable {
    case onDemand, offline, local

    var title: String {
        switch self {
        case .onDemand: "On demand"
        case .offline: "Available offline"
        case .local: "Local folder"
        }
    }

}

struct Replica: Codable {
    let origin: URL
    let owner: String
    let folder: URL?
    let device: String
    var mode: StorageMode
    var isDrive: Bool { mode != .local }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "app.classy.desktop.sync",
         kSecAttrAccount as String: origin.absoluteString + "#" + device]
    }

    func save(token: String) throws {
        if isDrive {
            return try Registration(origin: origin.absoluteString, token: token, offline: mode == .offline).save(device)
        }
        var item = query
        item[kSecValueData as String] = Data(token.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else {
            throw Failure.message("Unable to save the sync credential in Keychain.")
        }
    }

    func forget() throws {
        if isDrive { return try Registration.delete(device) }
        let result = SecItemDelete(query as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else {
            throw Failure.message("Could not remove Keychain item.")
        }
    }

    func credential() throws -> Data {
        if isDrive { return try Data(Registration.read(device).token.utf8) }
        var item = query
        item[kSecReturnData as String] = true
        var value: CFTypeRef?
        guard SecItemCopyMatching(item as CFDictionary, &value) == errSecSuccess,
              let token = value as? Data else { throw Failure.message("Unlock Keychain to sync.") }
        return token
    }

    func sync(action: SyncAction?) throws {
        guard !isDrive else { throw Failure.message("Local folder required.") }
        try run(token: credential(), action: action)
    }

    func run(token: Data, action: SyncAction?) throws {
        guard let folder else { throw Failure.message("Local folder required.") }
        let task = Process()
        task.executableURL = Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent("classy-sync")
        task.arguments = [folder.path]
        task.environment = ["CLASSY_PUBLISH_ATTACHMENTS":"1", "CLASSY_ISSUES_FILE":"1", "CLASSY_TREE_URL": origin.appendingPathComponent("api/sync").absoluteString]
        switch action {
        case .resolve(let receipt): task.environment?["CLASSY_RESOLVE"] = receipt
        case .publish(let file): task.environment?["CLASSY_PUBLISH"] = file.path
        case .restore(let key): task.environment?["CLASSY_RESTORE"] = key
        case nil: break
        }
        let input = Pipe()
        let errors = Pipe()
        task.standardInput = input
        task.standardOutput = FileHandle.nullDevice
        task.standardError = errors
        try task.run()
        try input.fileHandleForWriting.write(contentsOf: token)
        try input.fileHandleForWriting.close()
        let output = errors.fileHandleForReading.readDataToEndOfFile()
        task.waitUntilExit()
        if task.terminationStatus != 0 {
            let message = String(decoding: output, as: UTF8.self)
            if task.terminationStatus == 65 { throw Failure.attention(message) }
            throw Failure.message(message)
        }
    }
}
