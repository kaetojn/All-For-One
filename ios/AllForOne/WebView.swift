import SafariServices
import SwiftUI
import UIKit
import UserNotifications
import WebKit
import os

extension UIColor {
    /// A colour from public/styles.css that follows the phone's light/dark setting, as the page does.
    private static func afo(light: UInt32, dark: UInt32) -> UIColor {
        func rgb(_ v: UInt32) -> UIColor {
            UIColor(red: CGFloat(v >> 16 & 0xff) / 255, green: CGFloat(v >> 8 & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
        }
        return UIColor { $0.userInterfaceStyle == .dark ? rgb(dark) : rgb(light) }
    }
    /// Card stock, `--stock` (#e5ecf1 / #0d1524). The launch screen uses the same values (`Background` asset).
    static let afoBackground = afo(light: 0xe5ecf1, dark: 0x0d1524)
    /// Print ink, `--print` (#13294b / #e3eaf3).
    static let afoPrint = afo(light: 0x13294b, dark: 0xe3eaf3)
    /// Secondary ink, `--print-2` (#44566f / #a3b3c8).
    static let afoPrint2 = afo(light: 0x44566f, dark: 0xa3b3c8)
    /// Text on a print-coloured button, `--on-print` (#f3f6f8 / #0d1524).
    static let afoOnPrint = afo(light: 0xf3f6f8, dark: 0x0d1524)
}

enum AppConfig {
    /// The site the app shows, from the `AFOSiteURL` Info.plist key (set by the `AFO_SITE_URL` build setting).
    static let siteURL: URL = {
        if let text = Bundle.main.object(forInfoDictionaryKey: "AFOSiteURL") as? String,
           let url = URL(string: text), url.host != nil { return url }
        return URL(string: "https://all-for-one.kaetojn.workers.dev")!
    }()

    static var isRunningTests: Bool { NSClassFromString("XCTestCase") != nil }
}

/// Owns the web view, the bridge and the offline state.
@MainActor
final class WebShell: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
    @Published private(set) var offline = false

    let site: URL
    let bridge: Bridge
    let health: HealthCoordinator
    let reminders: Reminders
    let appleSignIn = AppleSignIn()
    let webView: WKWebView
    private let policy: NavigationPolicy
    private let log = Logger(subsystem: "com.kaetojn.allforone", category: "web")

    init(site: URL, keyStore: KeyStore = Keychain()) {
        self.site = site
        self.policy = NavigationPolicy(site: site)
        self.bridge = Bridge(site: site, keyStore: keyStore)
        let healthKit = HealthKitReader()
        self.health = HealthCoordinator(bridge: bridge, reader: healthKit, access: healthKit)
        self.reminders = Reminders(center: UNUserNotificationCenter.current())
        reminders.register(on: bridge)
        appleSignIn.register(on: bridge)

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.limitsNavigationsToAppBoundDomains = true
        config.allowsInlineMediaPlayback = true
        bridge.install(in: config.userContentController)
        #if DEBUG
        PageErrorLog.install(in: config.userContentController, bridge: bridge)
        #endif

        webView = WKWebView(frame: .zero, configuration: config)
        super.init()

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = .afoBackground
        webView.underPageBackgroundColor = .afoBackground
        webView.scrollView.backgroundColor = .afoBackground
        webView.scrollView.contentInsetAdjustmentBehavior = .never // the page pads for the safe area itself
        webView.allowsLinkPreview = false
        webView.allowsBackForwardNavigationGestures = false
        #if DEBUG
        webView.isInspectable = true
        #endif

        bridge.evaluate = { [weak webView] js in
            webView?.evaluateJavaScript(js, in: nil, in: .page) { _ in }
        }
        if !AppConfig.isRunningTests {
            health.observeForeground()
            reminders.observeForeground()
            Task { [reminders] in await reminders.topUp() }
        }
    }

    func start() {
        guard webView.url == nil, !AppConfig.isRunningTests else { return }
        webView.load(URLRequest(url: site))
    }

    func retry() {
        offline = false
        let current = webView.url.flatMap { Bridge.Origin(url: $0) == bridge.site ? $0 : nil }
        webView.load(URLRequest(url: current ?? site))
    }

    // MARK: Navigation

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        let isMainFrame = action.targetFrame?.isMainFrame ?? true
        let decision = policy.decide(url: url, isMainFrame: isMainFrame)
        if decision == .allow { return .allow }
        open(url, decision)
        return .cancel
    }

    /// `target="_blank"` and `window.open`: the site loads here, everything else goes out.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = action.request.url else { return nil }
        let decision = policy.decide(url: url, isMainFrame: true)
        if decision == .allow { webView.load(action.request) } else { open(url, decision) }
        return nil
    }

    private func open(_ url: URL, _ decision: NavigationPolicy.Decision) {
        switch decision {
        case .openInSafariView:
            guard let presenter = topViewController() else { return }
            let safari = SFSafariViewController(url: url)
            safari.preferredBarTintColor = .afoBackground
            safari.preferredControlTintColor = .afoPrint
            safari.dismissButtonStyle = .close
            presenter.present(safari, animated: true)
        case .openExternally:
            UIApplication.shared.open(url)
        case .allow, .cancel:
            break
        }
    }

    private func topViewController() -> UIViewController? {
        var top = webView.window?.rootViewController
        while let next = top?.presentedViewController { top = next }
        return top
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        offline = false
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        offline = false
        if let url = webView.url, Bridge.Origin(url: url) == bridge.site { health.pageDidFinish() }
        #if DEBUG
        // A smoke test of the bridge: an unregistered call must come back rejected with "unsupported". Never logs the key.
        let check = """
            if (!window.afoNative) return 'missing';
            let ping;
            try { await afoNative.call('debug.ping'); ping = 'resolved'; } catch (e) { ping = e.message; }
            return JSON.stringify({ platform: afoNative.platform, version: afoNative.version, hasKey: !!afoNative.key, ping });
            """
        webView.callAsyncJavaScript(check, arguments: [:], in: nil, in: .page) { [log] result in
            log.notice("afoNative \(String(describing: (try? result.get()) ?? "failed"), privacy: .public)")
        }
        #endif
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView.url == nil { webView.load(URLRequest(url: site)) } else { webView.reload() }
    }

    private func failed(_ error: Error) {
        let e = error as NSError
        // A navigation we cancelled (an outside link) or that another one replaced is not a failure.
        if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
        if e.domain == "WebKitErrorDomain" && e.code == 102 { return }
        log.notice("Load failed: \(e.domain, privacy: .public) \(e.code, privacy: .public)")
        offline = true
    }
}

#if DEBUG
/// Debug builds only: page errors and `console.error` go to the unified log (category `page`),
/// so they can be read with `log show` without Safari's Web Inspector.
final class PageErrorLog: NSObject, WKScriptMessageHandler {
    private static let log = Logger(subsystem: "com.kaetojn.allforone", category: "page")
    private static let script = """
        (function () {
          var send = function (text) { try { window.webkit.messageHandlers.afoLog.postMessage(String(text).slice(0, 500)); } catch (e) {} };
          window.addEventListener('error', function (e) { send('error: ' + e.message + ' at ' + e.filename + ':' + e.lineno); });
          window.addEventListener('unhandledrejection', function (e) { send('unhandled rejection: ' + (e.reason && e.reason.message || e.reason)); });
          var original = console.error;
          console.error = function () { send('console.error: ' + Array.prototype.join.call(arguments, ' ')); return original.apply(console, arguments); };
        })();
        """

    @MainActor static func install(in controller: WKUserContentController, bridge: Bridge) {
        controller.add(PageErrorLog(), contentWorld: .page, name: "afoLog")
        bridge.otherScripts = [WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true)]
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let text = message.body as? String else { return }
        Self.log.notice("\(text, privacy: .public)")
    }
}
#endif

/// A view that paints its window in the app's background, so nothing behind the web view is ever white.
final class ShellView: UIView {
    override func didMoveToWindow() {
        super.didMoveToWindow()
        window?.backgroundColor = .afoBackground
    }
}

struct WebView: UIViewRepresentable {
    let shell: WebShell

    func makeUIView(context: Context) -> ShellView {
        let view = ShellView()
        view.backgroundColor = .afoBackground
        let web = shell.webView
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            web.topAnchor.constraint(equalTo: view.topAnchor),
            web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        shell.start()
        return view
    }

    func updateUIView(_ uiView: ShellView, context: Context) {}
}
