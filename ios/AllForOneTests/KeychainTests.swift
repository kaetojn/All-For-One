import XCTest
@testable import AllForOne

final class KeychainTests: XCTestCase {
    private let keychain = Keychain(service: "com.kaetojn.allforone.tests.anthropic-key")

    override func setUp() { super.setUp(); keychain.set(nil) }
    override func tearDown() { keychain.set(nil); super.tearDown() }

    func testTheRealServiceName() {
        XCTAssertEqual(Keychain().service, "com.kaetojn.allforone.anthropic-key")
    }

    func testSetGetThenRemove() {
        XCTAssertNil(keychain.get())
        XCTAssertTrue(keychain.set("sk-ant-test-1"))
        XCTAssertEqual(keychain.get(), "sk-ant-test-1")
        XCTAssertTrue(keychain.set("sk-ant-test-2"))
        XCTAssertEqual(keychain.get(), "sk-ant-test-2")
        XCTAssertTrue(keychain.set(nil))
        XCTAssertNil(keychain.get())
    }

    func testRemovingAMissingKeyIsFine() {
        XCTAssertTrue(keychain.set(nil))
        XCTAssertTrue(keychain.set(nil))
        XCTAssertNil(keychain.get())
    }

    func testAnEmptyKeyRemovesIt() {
        keychain.set("sk-ant-test")
        XCTAssertTrue(keychain.set(""))
        XCTAssertNil(keychain.get())
    }
}
