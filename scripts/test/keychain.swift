// Compile alongside Replica.swift in the same source file to exercise its exact query.
extension Replica {
    func verifyCredential() throws {
        let value = UUID().uuidString
        var lookup = query
        lookup[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(lookup as CFDictionary, nil) == errSecItemNotFound else {
            throw Failure.message("Expected an unused test account.")
        }
        try save(token: value)
        do {
            guard SecItemCopyMatching(lookup as CFDictionary, &result) == errSecSuccess,
                  result as? Data == Data(value.utf8) else {
                throw Failure.message("Keychain round trip failed.")
            }
        } catch {
            try forget()
            throw error
        }
        try forget()
        guard SecItemCopyMatching(lookup as CFDictionary, nil) == errSecItemNotFound else {
            throw Failure.message("Test credential still exists.")
        }
    }
}

let test = Replica(origin: URL(string: "https://classy.invalid")!,
                   folder: FileManager.default.temporaryDirectory, device: UUID().uuidString, mode: .local)
do {
    try test.verifyCredential()
    print("Keychain save, lookup and deletion passed")
} catch {
    print(error.localizedDescription)
    exit(1)
}
