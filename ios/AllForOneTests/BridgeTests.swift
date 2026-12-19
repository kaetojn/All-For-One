import JavaScriptCore
import XCTest
@testable import AllForOne

final class FakeKeyStore: KeyStore {
    var key: String?
    init(_ key: String? = nil) { self.key = key }
    func get() -> String? { key }
    @discardableResult func set(_ key: String?) -> Bool { self.key = (key?.isEmpty ?? true) ? nil : key; return true }
}

/// Runs the injected script in JavaScriptCore with a stand-in for `webkit.messageHandlers.afo`,
/// and feeds its messages to the bridge the way WKWebView would.
@MainActor
final class Page {
    let context = JSContext()!
    var sent: [Any] = []

    init(bridge: Bridge, origin: String = "https://all-for-one.kaetojn.workers.dev") {
        context.exceptionHandler = { _, e in XCTFail("JS error: \(e?.toString() ?? "?")") }
        let post: @convention(block) (JSValue) -> Void = { [unowned self] m in self.sent.append(m.toObject() as Any) }
        context.setObject(post, forKeyedSubscript: "__post" as NSString)
        context.evaluateScript("""
            var window = this;
            window.location = { origin: \(Bridge.json(origin)) };
            window.webkit = { messageHandlers: { afo: { postMessage: function (m) { __post(m); } } } };
            window.events = [];
            window.dispatchEvent = function (e) { window.events.push(e); return true; };
            window.CustomEvent = function (type, init) { this.type = type; this.detail = init && init.detail; };
            """)
        context.evaluateScript(bridge.injectedScript())
        bridge.evaluate = { [unowned self] js in self.context.evaluateScript(js) }
    }

    @discardableResult func js(_ source: String) -> JSValue { context.evaluateScript(source) }

    /// Delivers everything the page posted, as if from `origin`.
    func deliver(to bridge: Bridge, from origin: Bridge.Origin, isMainFrame: Bool = true) async {
        let messages = sent
        sent = []
        for m in messages { await bridge.receive(m, isMainFrame: isMainFrame, origin: origin) }
    }
}

@MainActor
final class BridgeTests: XCTestCase {
    private let site = URL(string: "https://all-for-one.kaetojn.workers.dev")!
    private var siteOrigin: Bridge.Origin { Bridge.Origin(url: site)! }

    func testTheScriptDefinesThePlatformAndTheStoredKey() {
        let bridge = Bridge(site: site, keyStore: FakeKeyStore("sk-ant-abc"))
        let page = Page(bridge: bridge)
        XCTAssertEqual(page.js("afoNative.platform").toString(), "ios")
        XCTAssertEqual(page.js("afoNative.version").toString(), "1.0")
        XCTAssertEqual(page.js("afoNative.key").toString(), "sk-ant-abc")
        XCTAssertEqual(page.js("typeof afoNative.call + typeof afoNative.post").toString(), "functionfunction")
    }

    func testTheKeyIsOnlyGivenToTheSiteOrigin() {
        let store = FakeKeyStore("sk-ant-abc")
        let elsewhere = Page(bridge: Bridge(site: site, keyStore: store), origin: "https://evil.example")
        XCTAssertTrue(elsewhere.js("afoNative.key === null").toBool())
        let otherPort = Page(bridge: Bridge(site: URL(string: "http://localhost:8787")!, keyStore: store), origin: "http://localhost:9999")
        XCTAssertTrue(otherPort.js("afoNative.key === null").toBool())
        let local = Page(bridge: Bridge(site: URL(string: "http://localhost:8787")!, keyStore: store), origin: "http://localhost:8787")
        XCTAssertEqual(local.js("afoNative.key").toString(), "sk-ant-abc")
    }

    func testAKeyUpdateIsNotGivenToAnotherOrigin() async {
        let bridge = Bridge(site: site, keyStore: FakeKeyStore())
        let page = Page(bridge: bridge)
        page.js("afoNative.post('key.set', { key: 'sk-ant-new' })")
        await page.deliver(to: bridge, from: siteOrigin)
        let elsewhere = Page(bridge: bridge, origin: "https://evil.example")
        // The bridge only answers the site origin, but even a stray _setKey must not hand the key over.
        elsewhere.js("afoNative._setKey(['sk-ant-new'])")
        XCTAssertTrue(elsewhere.js("afoNative.key === null").toBool())
    }

    func testAResultThatIsNotJSONRejectsWithFailed() async {
        let bridge = Bridge(site: site, keyStore: FakeKeyStore())
        bridge.handle("health.status") { _ in ["at": Date()] }
        let page = Page(bridge: bridge)
        page.js("afoNative.call('health.status').then(function () { window.outcome = 'resolved'; }, function (e) { window.outcome = e.message; })")
        await page.deliver(to: bridge, from: siteOrigin)
        XCTAssertEqual(page.js("outcome").toString(), "failed")
    }

    func testTheKeyIsNullWithoutOne() {
        let page = Page(bridge: Bridge(site: site, keyStore: FakeKeyStore()))
        XCTAssertTrue(page.js("afoNative.key === null").toBool())
    }

    func testAnAwkwardKeyIsEncodedSafely() {
        let awkward = "a\"b'c\\d</script>\u{2028}e"
        let page = Page(bridge: Bridge(site: site, keyStore: FakeKeyStore(awkward)))
        XCTAssertEqual(page.js("afoNative.key").toString(), awkward)
    }

    func testACallIsAnsweredThroughTheBridge() async {
        let bridge = Bridge(site: site, keyStore: FakeKeyStore())
        bridge.handle("echo") { args in ["got": args["n"] ?? NSNull(), "quote": "\"</script>"] }
        let page = Page(bridge: bridge)
        page.js("afoNative.call('echo', { n: 7 }).then(function (r) { window.result = r; })")
        await page.deliver(to: bridge, from: siteOrigin)
        XCTAssertEqual(page.js("result.got").toInt32(), 7)
        XCTAssertEqual(page.js("result.quote").toString(), "\"</script>")
    }

    func testAnUnknownNameRejectsWithUnsupported() async {
        let bridge = Bridge(site: site, keyStore: FakeKeyStore())
        let page = Page(bridge: bridge)
        page.js("afoNative.call('health.nope').then(function () { window.outcome = 'resolved'; }, function (e) { window.outcome = (e instanceof Error) + ':' + e.message; })")
        await page.deliver(to: bridge, from: siteOrigin)
        XCTAssertEqual(page.js("outcome").toString(), "true:unsupported")
    }

    func testAThrowingHandlerRejectsWithItsMessage() async {
        let bridge = Bridge(site: site, keyStore: FakeKeyStore())
        bridge.handle("apple.signIn") { _ in throw BridgeError.cancelled }
        let page = Page(bridge: bridge)
        page.js("afoNative.call('apple.signIn', { nonce: 'x' }).catch(function (e) { window.outcome = e.message; })")
        await page.deliver(to: bridge, from: siteOrigin)
        XCTAssertEqual(page.js("outcome").toString(), "cancelled")
    }

    func testAReplyMeantForAnEarlierPageLoadIsDropped() async {
        let bridge = Bridge(site: site, keyStore: FakeKeyStore())
        bridge.handle("echo") { args in args["n"] }
        let before = Page(bridge: bridge)
        before.js("afoNative.call('echo', { n: 1 })")
        let stale = before.sent
        let after = Page(bridge: bridge) // the page reloaded; bridge replies now go to the new page
        after.js("afoNative.call('echo', { n: 2 }).then(function (r) { window.result = r; })")
        for m in stale { await bridge.receive(m, isMainFrame: true, origin: siteOrigin) }
        XCTAssertTrue(after.js("typeof result === 'undefined'").toBool())
        await after.deliver(to: bridge, from: siteOrigin)
        XCTAssertEqual(after.js("result").toInt32(), 2)
    }

    func testAMessageFromAnotherOriginIsIgnored() async {
        let bridge = Bridge(site: site, keyStore: FakeKeyStore())
        var ran = false
        bridge.handle("health.status") { _ in ran = true; return ["available": true] }
        var evaluated: [String] = []
        let page = Page(bridge: bridge)
        bridge.evaluate = { evaluated.append($0) }
        page.js("afoNative.call('health.status')")
        await page.deliver(to: bridge, from: Bridge.Origin(scheme: "https", host: "evil.example", port: 443))
        page.js("afoNative.call('health.status')")
        await page.deliver(to: bridge, from: Bridge.Origin(scheme: "http", host: "all-for-one.kaetojn.workers.dev", port: 80))
        XCTAssertFalse(ran)
        XCTAssertTrue(evaluated.isEmpty)
    }

    func testAMessageFromASubframeIsIgnored() async {
        let bridge = Bridge(site: site, keyStore: FakeKeyStore())
        var ran = false
        bridge.handle("health.status") { _ in ran = true; return nil }
        let page = Page(bridge: bridge)
        page.js("afoNative.call('health.status')")
        await page.deliver(to: bridge, from: siteOrigin, isMainFrame: false)
        XCTAssertFalse(ran)
    }

    func testOriginsCompareSchemeHostAndPort() {
        XCTAssertEqual(Bridge.Origin(url: URL(string: "https://all-for-one.kaetojn.workers.dev/privacy")!), siteOrigin)
        XCTAssertEqual(Bridge.Origin(url: URL(string: "http://localhost:8787")!), Bridge.Origin(scheme: "http", host: "localhost", port: 8787))
        XCTAssertNotEqual(Bridge.Origin(url: URL(string: "http://localhost:8788")!), Bridge.Origin(scheme: "http", host: "localhost", port: 8787))
        XCTAssertEqual(Bridge.Origin(scheme: "HTTPS", host: "All-For-One.kaetojn.workers.dev", port: 0), siteOrigin)
    }

    func testKeySetWritesTheStoreAndUpdatesThePage() async {
        let store = FakeKeyStore()
        let bridge = Bridge(site: site, keyStore: store)
        let page = Page(bridge: bridge)
        page.js("afoNative.post('key.set', { key: 'sk-ant-new' })")
        await page.deliver(to: bridge, from: siteOrigin)
        XCTAssertEqual(store.key, "sk-ant-new")
        XCTAssertEqual(page.js("afoNative.key").toString(), "sk-ant-new")
        XCTAssertTrue(bridge.injectedScript().contains("\"sk-ant-new\""))

        page.js("afoNative.post('key.set', { key: null })")
        await page.deliver(to: bridge, from: siteOrigin)
        XCTAssertNil(store.key)
        XCTAssertTrue(page.js("afoNative.key === null").toBool())
    }

    func testKeySetNullWithNoKeyIsHarmless() async {
        let store = FakeKeyStore()
        let bridge = Bridge(site: site, keyStore: store)
        let page = Page(bridge: bridge)
        page.js("afoNative.post('key.set', { key: null }); afoNative.post('key.set', { key: null })")
        await page.deliver(to: bridge, from: siteOrigin)
        XCTAssertNil(store.key)
        XCTAssertTrue(page.js("afoNative.key === null").toBool())
    }

    func testAPostToAnUnknownNameDoesNothing() async {
        let bridge = Bridge(site: site, keyStore: FakeKeyStore())
        let page = Page(bridge: bridge)
        page.js("afoNative.post('reminders.loggedToday')")
        await page.deliver(to: bridge, from: siteOrigin)
        XCTAssertTrue(page.sent.isEmpty)
    }

    func testEmitDispatchesACustomEvent() {
        let bridge = Bridge(site: site, keyStore: FakeKeyStore())
        let page = Page(bridge: bridge)
        bridge.emit("afo-health", detail: ["days": [["date": "2026-12-18", "steps": 8421]]])
        XCTAssertEqual(page.js("events[0].type").toString(), "afo-health")
        XCTAssertEqual(page.js("events[0].detail.days[0].steps").toInt32(), 8421)
    }

    func testMalformedMessagesAreIgnored() async {
        let bridge = Bridge(site: site, keyStore: FakeKeyStore())
        var evaluated: [String] = []
        bridge.evaluate = { evaluated.append($0) }
        for body: Any in ["nope", ["kind": "call"], ["kind": "call", "id": "1", "name": "x"], ["kind": "call", "id": -1, "name": "x"], ["kind": "zap", "name": "x"]] {
            await bridge.receive(body, isMainFrame: true, origin: siteOrigin)
        }
        XCTAssertTrue(evaluated.isEmpty)
    }
}
