import Foundation
import Security

/// Somewhere to keep the user's Anthropic key. The bridge uses it; tests use a fake.
protocol KeyStore: AnyObject {
    func get() -> String?
    /// Saves the key, or removes it when `key` is nil or empty. Removing a missing key succeeds.
    @discardableResult func set(_ key: String?) -> Bool
}

/// The user's Anthropic key in the Keychain, on this device only.
final class Keychain: KeyStore {
    let service: String
    private let account = "anthropic"

    init(service: String = "com.kaetojn.allforone.anthropic-key") {
        self.service = service
    }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    func get() -> String? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data, let key = String(data: data, encoding: .utf8), !key.isEmpty
        else { return nil }
        return key
    }

    @discardableResult
    func set(_ key: String?) -> Bool {
        guard let key, !key.isEmpty else {
            let status = SecItemDelete(query as CFDictionary)
            return status == errSecSuccess || status == errSecItemNotFound
        }
        let data = Data(key.utf8)
        let update = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return true }
        guard update == errSecItemNotFound else { return false }
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }
}
