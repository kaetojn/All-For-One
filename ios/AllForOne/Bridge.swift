import Foundation
import WebKit
import os

/// A reason a `call` failed. Its message is what the page sees as `error.message`.
struct BridgeError: Error, Equatable {
    let message: String
    static let unsupported = BridgeError(message: "unsupported")
    static let cancelled = BridgeError(message: "cancelled")
    static let failed = BridgeError(message: "failed")
}

/// Connects the page to the app. It injects `window.afoNative` at document start (main frame only),
/// takes messages from `webkit.messageHandlers.afo`, routes them to handlers by name, answers `call`s
/// and sends events to the page. It only listens to the main frame on the site's own origin.
///
/// Page → app message shapes: `{ kind: 'call', page, id, name, args }` and `{ kind: 'post', name, args }`.
/// `page` is a random token per page load, echoed in the reply, so an answer that arrives after a reload
/// can't settle the new page's call with the same `id`.
@MainActor
final class Bridge: NSObject, WKScriptMessageHandler {
    typealias Handler = ([String: Any]) async throws -> Any?

    /// Scheme, host and port, with default ports filled in, so origins compare reliably.
    struct Origin: Equatable {
        let scheme: String
        let host: String
        let port: Int

        init(scheme: String, host: String, port: Int) {
            self.scheme = scheme.lowercased()
            self.host = host.lowercased()
            self.port = port > 0 ? port : (self.scheme == "https" ? 443 : self.scheme == "http" ? 80 : 0)
        }

        init?(url: URL) {
            guard let scheme = url.scheme, let host = url.host, !host.isEmpty else { return nil }
            self.init(scheme: scheme, host: host, port: url.port ?? 0)
        }

        @MainActor init(_ origin: WKSecurityOrigin) {
            self.init(scheme: origin.protocol, host: origin.host, port: origin.port)
        }

        /// As the page's `location.origin` writes it: the port only when it isn't the scheme's default.
        var serialized: String {
            let isDefault = (scheme == "https" && port == 443) || (scheme == "http" && port == 80)
            return isDefault ? "\(scheme)://\(host)" : "\(scheme)://\(host):\(port)"
        }
    }

    static let messageName = "afo"
    static let version = "1.0"

    let site: Origin
    private let keyStore: KeyStore
    private var handlers: [String: Handler] = [:]
    private weak var controller: WKUserContentController?
    private let log = Logger(subsystem: "com.kaetojn.allforone", category: "bridge")

    /// Runs JavaScript in the page. The web view sets this; tests point it at JavaScriptCore.
    var evaluate: (String) -> Void = { _ in }

    init(site: URL, keyStore: KeyStore) {
        guard let origin = Origin(url: site) else { preconditionFailure("The site URL needs a scheme and host") }
        self.site = origin
        self.keyStore = keyStore
        super.init()
        handle("key.set") { [weak self] args in
            self?.setKey(args["key"] as? String)
            return nil
        }
    }

    /// Registers what to do for a message name. A later registration replaces an earlier one.
    func handle(_ name: String, _ fn: @escaping Handler) {
        handlers[name] = fn
    }

    // MARK: Into the web view

    /// Other scripts that share the content controller. They are added back whenever the bridge script is rebuilt.
    var otherScripts: [WKUserScript] = [] {
        didSet { installScript() }
    }

    /// Adds the script and the message handler to a web view's content controller.
    func install(in controller: WKUserContentController) {
        self.controller = controller
        controller.add(self, contentWorld: .page, name: Self.messageName)
        installScript()
    }

    private func installScript() {
        guard let controller else { return }
        controller.removeAllUserScripts()
        controller.addUserScript(WKUserScript(source: injectedScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        otherScripts.forEach(controller.addUserScript)
    }

    /// The `window.afoNative` script, built with the key as it is now.
    func injectedScript() -> String {
        """
        (function () {
          'use strict';
          if (window.afoNative) return;
          var handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(Self.messageName);
          if (!handler) return;
          var pending = {};
          var nextId = 1;
          var page = Math.random().toString(36).slice(2) + Date.now().toString(36);
          // The key only ever goes to the site itself.
          var onSite = !!window.location && window.location.origin === \(Self.json(site.serialized));
          var plain = function (args) { return args && typeof args === 'object' ? args : {}; };
          var native = {
            platform: 'ios',
            version: \(Self.json(Self.version)),
            key: onSite ? \(Self.json(keyStore.get())) : null,
            call: function (name, args) {
              return new Promise(function (resolve, reject) {
                var id = nextId++;
                pending[id] = { resolve: resolve, reject: reject };
                try { handler.postMessage({ kind: 'call', page: page, id: id, name: String(name), args: plain(args) }); }
                catch (e) { delete pending[id]; reject(new Error('unsupported')); }
              });
            },
            post: function (name, args) {
              args = plain(args);
              if (name === 'key.set' && onSite) native.key = (typeof args.key === 'string' && args.key) || null;
              try { handler.postMessage({ kind: 'post', name: String(name), args: args }); } catch (e) { /* nothing to tell */ }
            }
          };
          Object.defineProperty(native, '_reply', { value: function (from, id, ok, box) {
            if (from !== page) return;
            var p = pending[id];
            if (!p) return;
            delete pending[id];
            if (ok) p.resolve(box[0]); else p.reject(new Error(box[0]));
          } });
          Object.defineProperty(native, '_setKey', { value: function (box) { native.key = onSite ? box[0] : null; } });
          Object.defineProperty(window, 'afoNative', { value: native, enumerable: true });
        })();
        """
    }

    // MARK: From the page

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let body = message.body
        let isMainFrame = message.frameInfo.isMainFrame
        let origin = Origin(message.frameInfo.securityOrigin)
        Task { await self.receive(body, isMainFrame: isMainFrame, origin: origin) }
    }

    /// Handles one message. Anything not from the site's main frame, or not shaped like a message, is ignored.
    func receive(_ body: Any, isMainFrame: Bool, origin: Origin) async {
        guard isMainFrame, origin == site else {
            log.notice("Ignored a message from \(origin.scheme, privacy: .public)://\(origin.host, privacy: .public)")
            return
        }
        guard let message = body as? [String: Any], let kind = message["kind"] as? String,
              let name = message["name"] as? String else { return }
        let args = message["args"] as? [String: Any] ?? [:]

        switch kind {
        case "post":
            _ = try? await handlers[name]?(args)
        case "call":
            guard let number = message["id"] as? NSNumber, CFGetTypeID(number) == CFNumberGetTypeID(),
                  number.doubleValue == Double(number.intValue), number.intValue > 0 else { return }
            guard let page = message["page"] as? String, !page.isEmpty, page.count <= 64 else { return }
            let call = CallID(page: page, id: number.intValue)
            guard let handler = handlers[name] else { return reply(call, error: .unsupported) }
            do {
                let result = try await handler(args)
                guard let json = Self.box(result) else {
                    #if DEBUG
                    log.error("\(name, privacy: .public) returned a value that is not JSON, so the call was rejected")
                    #endif
                    return reply(call, error: .failed)
                }
                reply(call, ok: true, box: json)
            } catch let error as BridgeError {
                reply(call, error: error)
            } catch {
                log.error("\(name, privacy: .public) failed: \(error.localizedDescription, privacy: .public)")
                reply(call, error: .failed)
            }
        default:
            return
        }
    }

    // MARK: Back to the page

    /// Sends `window.dispatchEvent(new CustomEvent(name, { detail }))`.
    func emit(_ event: String, detail: Any?) {
        guard let json = Self.box(detail) else {
            #if DEBUG
            log.error("The \(event, privacy: .public) event's detail is not JSON, so it was not sent")
            #endif
            return
        }
        evaluate("window.dispatchEvent(new CustomEvent(\(Self.json(event)), { detail: \(json)[0] }));")
    }

    private struct CallID {
        let page: String
        let id: Int
    }

    private func reply(_ call: CallID, error: BridgeError) {
        reply(call, ok: false, box: Self.box(error.message) ?? "[\"failed\"]")
    }

    private func reply(_ call: CallID, ok: Bool, box: String) {
        evaluate("window.afoNative && window.afoNative._reply(\(Self.json(call.page)), \(call.id), \(ok), \(box));")
    }

    private func setKey(_ key: String?) {
        let key = (key?.isEmpty ?? true) ? nil : key
        if !keyStore.set(key) { log.error("Could not save the key to the Keychain") }
        evaluate("window.afoNative && window.afoNative._setKey([\(Self.json(keyStore.get()))]);")
        installScript()
    }

    // MARK: JSON

    /// `[value]` as JSON, so any value (including null and plain strings) is a valid literal.
    /// Nil when the value can't be written as JSON.
    private static func box(_ value: Any?) -> String? {
        let array: [Any] = [value ?? NSNull()]
        guard JSONSerialization.isValidJSONObject(array),
              let data = try? JSONSerialization.data(withJSONObject: array, options: [.fragmentsAllowed]),
              let text = String(data: data, encoding: .utf8) else { return nil }
        // U+2028 and U+2029 are fine in modern JavaScript, but escape them so the source stays one line.
        return text.replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
    }

    /// A string, number, bool or nil as a JSON literal (only ever called with JSON-safe values).
    static func json(_ value: Any?) -> String {
        box(value).map { "\($0)[0]" } ?? "null"
    }
}
