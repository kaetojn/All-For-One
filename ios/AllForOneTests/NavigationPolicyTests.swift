import XCTest
@testable import AllForOne

final class NavigationPolicyTests: XCTestCase {
    private let live = NavigationPolicy(site: URL(string: "https://all-for-one.kaetojn.workers.dev")!)
    private let local = NavigationPolicy(site: URL(string: "http://localhost:8787")!)

    func testTheSiteAndItsPagesAreAllowed() {
        XCTAssertEqual(live.decide(url: URL(string: "https://all-for-one.kaetojn.workers.dev")!, isMainFrame: true), .allow)
        XCTAssertEqual(live.decide(url: URL(string: "https://all-for-one.kaetojn.workers.dev/privacy")!, isMainFrame: true), .allow)
        XCTAssertEqual(live.decide(url: URL(string: "https://all-for-one.kaetojn.workers.dev:443/?tab=you")!, isMainFrame: true), .allow)
        XCTAssertEqual(local.decide(url: URL(string: "http://localhost:8787/privacy")!, isMainFrame: true), .allow)
    }

    func testAboutBlankIsAllowed() {
        XCTAssertEqual(live.decide(url: URL(string: "about:blank")!, isMainFrame: true), .allow)
        XCTAssertEqual(live.decide(url: URL(string: "about:blank")!, isMainFrame: false), .allow)
    }

    func testOutsideSitesOpenInTheSafariView() {
        XCTAssertEqual(live.decide(url: URL(string: "https://console.anthropic.com")!, isMainFrame: true), .openInSafariView)
        XCTAssertEqual(live.decide(url: URL(string: "https://claude.ai")!, isMainFrame: true), .openInSafariView)
        XCTAssertEqual(local.decide(url: URL(string: "https://all-for-one.kaetojn.workers.dev/privacy")!, isMainFrame: true), .openInSafariView)
    }

    func testTheSameHostOnAnotherSchemeOrPortIsOutside() {
        XCTAssertEqual(live.decide(url: URL(string: "http://all-for-one.kaetojn.workers.dev/")!, isMainFrame: true), .openInSafariView)
        XCTAssertEqual(local.decide(url: URL(string: "http://localhost:9999/")!, isMainFrame: true), .openInSafariView)
        XCTAssertEqual(live.decide(url: URL(string: "https://all-for-one.kaetojn.workers.dev.evil.example/")!, isMainFrame: true), .openInSafariView)
    }

    func testMailAndPhoneLinksGoToTheSystem() {
        XCTAssertEqual(live.decide(url: URL(string: "mailto:manlikewe@gmail.com")!, isMainFrame: true), .openExternally)
        XCTAssertEqual(live.decide(url: URL(string: "tel:+15555550123")!, isMainFrame: true), .openExternally)
    }

    func testOutsideFramesAreCancelledNotOpened() {
        XCTAssertEqual(live.decide(url: URL(string: "https://all-for-one.kaetojn.workers.dev/x")!, isMainFrame: false), .allow)
        XCTAssertEqual(live.decide(url: URL(string: "https://ads.example.com/frame")!, isMainFrame: false), .cancel)
        XCTAssertEqual(live.decide(url: URL(string: "javascript:alert(1)")!, isMainFrame: true), .cancel)
    }
}
