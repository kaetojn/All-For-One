import AuthenticationServices
import UIKit
import os

/// Native Sign in with Apple for the page's `apple.signIn` call.
///
/// The page sends the nonce already hashed (base64url of SHA-256 of its raw nonce). It goes into the
/// request as it is, because the server checks the token's `nonce` claim equals that hash.
/// Tokens are never logged or put in an error.
@MainActor
final class AppleSignIn: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    /// The rejection for anything but a cancel. The page shows its own wording.
    nonisolated static let failed = BridgeError(message: "Apple sign-in didn't work.")
    nonisolated static let busy = BridgeError(message: "busy")

    private var continuation: CheckedContinuation<[String: String], Error>?
    private var controller: ASAuthorizationController?
    private let log = Logger(subsystem: "com.kaetojn.allforone", category: "apple")

    /// Adds `apple.signIn` to the bridge.
    func register(on bridge: Bridge) {
        bridge.handle("apple.signIn") { [weak self] args in
            guard let self else { throw Self.failed }
            return try await self.signIn(nonce: args["nonce"] as? String ?? "")
        }
    }

    /// Shows Apple's sheet and returns `{ id_token, code }`. Only one at a time: a second call while one
    /// is open rejects with `busy`.
    func signIn(nonce: String) async throws -> [String: String] {
        guard continuation == nil else { throw Self.busy }
        guard !nonce.isEmpty, nonce.count <= 256 else { throw Self.failed }

        let request = ASAuthorizationAppleIDProvider().createRequest()
        request.requestedScopes = [.email]
        request.nonce = nonce
        let controller = ASAuthorizationController(authorizationRequests: [request])
        controller.delegate = self
        controller.presentationContextProvider = self

        return try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            self.controller = controller
            controller.performRequests()
        }
    }

    private func finish(_ result: Result<[String: String], BridgeError>) {
        let continuation = self.continuation
        self.continuation = nil
        self.controller = nil
        continuation?.resume(with: result.mapError { $0 as Error })
    }

    // MARK: Pure parts

    /// A cancel by the user is exactly `cancelled`, which the page drops silently. Anything else is generic.
    nonisolated static func bridgeError(for error: Error) -> BridgeError {
        let e = error as NSError
        if e.domain == ASAuthorizationError.errorDomain && e.code == ASAuthorizationError.canceled.rawValue { return .cancelled }
        return failed
    }

    /// The token and code as UTF-8 strings, or `failed` if either is missing or isn't text.
    nonisolated static func tokens(identityToken: Data?, authorizationCode: Data?) throws -> [String: String] {
        guard let tokenData = identityToken, let codeData = authorizationCode,
              let token = String(data: tokenData, encoding: .utf8), let code = String(data: codeData, encoding: .utf8),
              !token.isEmpty, !code.isEmpty else { throw failed }
        return ["id_token": token, "code": code]
    }

    // MARK: ASAuthorizationControllerDelegate

    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential else {
            log.error("Apple sign-in returned an unexpected credential type")
            return finish(.failure(Self.failed))
        }
        do {
            finish(.success(try Self.tokens(identityToken: credential.identityToken, authorizationCode: credential.authorizationCode)))
        } catch {
            log.error("Apple sign-in returned no usable token or code")
            finish(.failure(Self.failed))
        }
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        let mapped = Self.bridgeError(for: error)
        if mapped != .cancelled {
            let e = error as NSError
            log.error("Apple sign-in failed: \(e.domain, privacy: .public) \(e.code, privacy: .public)")
        }
        finish(.failure(mapped))
    }

    // MARK: ASAuthorizationControllerPresentationContextProviding

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        if let window = windows.first(where: \.isKeyWindow) ?? windows.first { return window }
        if let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
            return UIWindow(windowScene: scene)
        }
        return UIWindow(frame: .zero)
    }
}
