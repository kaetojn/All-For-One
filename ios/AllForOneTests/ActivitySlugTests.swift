import HealthKit
import XCTest
@testable import AllForOne

final class ActivitySlugTests: XCTestCase {
    func testTheListedActivities() {
        XCTAssertEqual(ActivitySlug.from(.walking), "walking")
        XCTAssertEqual(ActivitySlug.from(.running), "running")
        XCTAssertEqual(ActivitySlug.from(.cycling), "cycling")
        XCTAssertEqual(ActivitySlug.from(.swimming), "swimming")
        XCTAssertEqual(ActivitySlug.from(.hiking), "hiking")
        XCTAssertEqual(ActivitySlug.from(.highIntensityIntervalTraining), "hiit")
        XCTAssertEqual(ActivitySlug.from(.yoga), "yoga")
        XCTAssertEqual(ActivitySlug.from(.socialDance), "dance")
        XCTAssertEqual(ActivitySlug.from(.rowing), "rowing")
        XCTAssertEqual(ActivitySlug.from(.elliptical), "elliptical")
    }

    func testStrengthTraining() {
        XCTAssertEqual(ActivitySlug.from(.traditionalStrengthTraining), "strength")
        XCTAssertEqual(ActivitySlug.from(.functionalStrengthTraining), "strength")
    }

    func testAnUnlistedTypeIsOther() {
        XCTAssertEqual(ActivitySlug.from(.archery), "other")
        XCTAssertEqual(ActivitySlug.from(.other), "other")
    }

    func testEverySlugIsOneTheServerAccepts() {
        let allowed: Set = ["walking", "running", "cycling", "swimming", "hiking", "strength", "hiit", "yoga", "dance", "rowing", "elliptical", "other"]
        for raw in UInt(0)...UInt(100) {
            guard let type = HKWorkoutActivityType(rawValue: raw) else { continue }
            XCTAssertTrue(allowed.contains(ActivitySlug.from(type)), "raw \(raw)")
        }
    }
}
