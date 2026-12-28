import Foundation
import Security
import CryptoKit

struct Registration: Codable, Sendable {
    let origin: String
    let token: String
    let offline: Bool

    private static func group(_ device: String) throws -> String {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "ClassyKeychainGroup") as? String,
              !group.isEmpty, !device.isEmpty else { throw CocoaError(.featureUnsupported) }
        return group
    }

    static func cache(_ device: String) throws -> URL {
        guard let shared = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: try group(device)) else {
            throw CocoaError(.fileReadNoPermission)
        }
        let key = SHA256.hash(data: Data(device.utf8)).map { String(format: "%02x", $0) }.joined()
        return shared.appendingPathComponent(key, isDirectory: true)
    }

    static func query(_ device: String) throws -> [String: Any] {
        return [kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: "app.classy.drive",
                kSecAttrAccount as String: device,
                kSecAttrAccessGroup as String: try group(device),
                kSecUseDataProtectionKeychain as String: true]
    }

    static func read(_ device: String) throws -> Self {
        var item = try query(device)
        item[kSecReturnData as String] = true
        var data: CFTypeRef?
        guard SecItemCopyMatching(item as CFDictionary, &data) == errSecSuccess, let bytes = data as? Data else {
            throw CocoaError(.fileReadNoPermission)
        }
        return try JSONDecoder().decode(Self.self, from: bytes)
    }

    func save(_ device: String) throws {
        guard let url = URL(string: origin), let host = url.host,
              url.scheme == "https" || (url.scheme == "http" && ["localhost","127.0.0.1"].contains(host)),
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              ["","/"].contains(url.path), !token.isEmpty else { throw CocoaError(.fileReadCorruptFile) }
        let item = try Self.query(device)
        let changes: [String: Any] = [kSecValueData as String: try JSONEncoder().encode(self),
                                       kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(item as CFDictionary, changes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(item.merging(changes) { _, next in next } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw CocoaError(.fileWriteNoPermission) }
    }

    static func delete(_ device: String) throws {
        let status = SecItemDelete(try query(device) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw CocoaError(.fileWriteNoPermission) }
    }
}

struct SyncIssue: Codable, Hashable {
    let path: String
    let reason: String
    let identifier: String?

    static func load(device: String, folder: URL?) -> [SyncIssue] {
        if let folder {
            guard let data = try? Data(contentsOf: folder.appendingPathComponent(".classy/issues.json")) else { return [] }
            return (try? JSONDecoder().decode([SyncIssue].self, from: data)) ?? []
        }
        guard let cache = try? Registration.cache(device),
              let files = try? FileManager.default.contentsOfDirectory(at: cache, includingPropertiesForKeys: nil) else { return [] }
        return files.filter { $0.lastPathComponent.hasPrefix("issue-") }.compactMap { file in
            guard let data = try? Data(contentsOf: file) else { return nil }
            return try? JSONDecoder().decode(SyncIssue.self, from: data)
        }.sorted { $0.path < $1.path }
    }

    static func record(_ id: String, in directory: URL, issue: SyncIssue?) throws {
        let key = SHA256.hash(data: Data(id.utf8)).map { String(format: "%02x", $0) }.joined()
        let file = directory.appendingPathComponent("issue-" + key)
        if let issue { try JSONEncoder().encode(issue).write(to: file, options: .atomic) }
        else { try? FileManager.default.removeItem(at: file) }
    }
}
