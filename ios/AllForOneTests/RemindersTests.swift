import AuthenticationServices
import UserNotifications
import XCTest
@testable import AllForOne

/// Stands in for `UNUserNotificationCenter`: keeps pending requests in memory and records every call.
final class FakeNotificationCenter: NotificationScheduling {
    var grant = true
    private(set) var authorizationRequests = 0
    private(set) var added: [UNNotificationRequest] = []
    private(set) var removed: [[String]] = []
    private(set) var pending: [String: UNNotificationRequest] = [:]

    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool {
        authorizationRequests += 1
        return grant
    }

    func add(_ request: UNNotificationRequest) async throws {
        added.append(request)
        pending[request.identifier] = request
    }

    func pendingNotificationRequests() async -> [UNNotificationRequest] {
        Array(pending.values)
    }

    func removePendingNotificationRequests(withIdentifiers identifiers: [String]) {
        removed.append(identifiers)
        identifiers.forEach { pending.removeValue(forKey: $0) }
    }

    var pendingIDs: [String] { pending.keys.sorted() }

    func components(_ id: String) -> DateComponents? {
        (pending[id]?.trigger as? UNCalendarNotificationTrigger)?.dateComponents
    }

    /// Adds a request directly, as if something else scheduled it.
    func seed(_ id: String) {
        pending[id] = UNNotificationRequest(identifier: id, content: UNMutableNotificationContent(), trigger: nil)
    }
}

@MainActor
final class RemindersTests: XCTestCase {
    private let calendar = HealthFixture.calendar
    /// 2026-12-18 10:00 in Toronto.
    private let tenAM = HealthFixture.local(2026, 12, 18, 10, 0)
    private var center: FakeNotificationCenter!
    private var defaults: UserDefaults!
    private var clock: Date!
    private var reminders: Reminders!

    override func setUp() async throws {
        center = FakeNotificationCenter()
        let name = "afo.tests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        clock = HealthFixture.local(2026, 12, 18, 7, 0)
        reminders = Reminders(center: center, defaults: defaults, calendar: calendar, now: { [unowned self] in self.clock })
    }

    private func ids(_ slot: Int, days: ClosedRange<Int>) -> [String] {
        days.map { "afo.reminder.2026-12-\($0).\(slot)" }
    }

    // MARK: The brief's cases

    func testSetSchedulesBothDailyTimes() async {
        let granted = await reminders.set(times: ["08:00", "20:30"])
        XCTAssertTrue(granted)
        XCTAssertEqual(center.pendingIDs, (ids(1, days: 18...24) + ids(2, days: 18...24)).sorted())

        let morning = center.components("afo.reminder.2026-12-18.1")
        XCTAssertEqual([morning?.year, morning?.month, morning?.day, morning?.hour, morning?.minute], [2026, 12, 18, 8, 0])
        let evening = center.components("afo.reminder.2026-12-24.2")
        XCTAssertEqual([evening?.year, evening?.month, evening?.day, evening?.hour, evening?.minute], [2026, 12, 24, 20, 30])
        XCTAssertFalse((center.pending["afo.reminder.2026-12-18.1"]?.trigger as? UNCalendarNotificationTrigger)?.repeats ?? true)

        let workout = center.pending["afo.reminder.2026-12-20.1"]?.content
        XCTAssertEqual(workout?.title, "All For One")
        XCTAssertEqual(workout?.body, "Your workout is ready when you are.")
        let checkIn = center.pending["afo.reminder.2026-12-20.2"]?.content
        XCTAssertEqual(checkIn?.title, "All For One")
        XCTAssertEqual(checkIn?.body, "Quick check-in: log today's weight and food.")
    }

    func testLoggedTodayAtTenRemovesTodaysLaterReminderAndKeepsTomorrows() async {
        _ = await reminders.set(times: ["08:00", "20:00"])
        clock = tenAM
        reminders.loggedToday(now: tenAM)
        XCTAssertFalse(center.pendingIDs.contains("afo.reminder.2026-12-18.2"))
        XCTAssertFalse(center.pendingIDs.contains("afo.reminder.2026-12-18.1"))
        XCTAssertTrue(center.pendingIDs.contains("afo.reminder.2026-12-19.1"))
        XCTAssertTrue(center.pendingIDs.contains("afo.reminder.2026-12-19.2"))
        XCTAssertEqual(center.pendingIDs.count, 12)
    }

    func testInvalidTimesAreIgnored() async {
        let granted = await reminders.set(times: ["25:00", "20:00"])
        XCTAssertTrue(granted)
        XCTAssertEqual(center.pendingIDs, ids(2, days: 18...24), "the bad slot 1 is dropped, slot 2 keeps its number")

        center = FakeNotificationCenter()
        reminders = Reminders(center: center, defaults: defaults, calendar: calendar, now: { [unowned self] in self.clock })
        for bad in ["7:00", "07:60", "24:00", "-1:00", "0800", "08:00:00", "", " 08:00", "08:0a"] {
            _ = await reminders.set(times: [bad, "21:00"])
            XCTAssertEqual(center.pendingIDs, ids(2, days: 18...24), "\(bad) should be ignored")
        }
        _ = await reminders.set(times: ["00:00", "23:59"])
        XCTAssertEqual(center.pendingIDs.count, 13, "00:00 today has passed at 07:00, so slot 1 has six")
    }

    // MARK: Turning off and permission

    func testEmptyTimesClearEverythingWithoutAsking() async {
        _ = await reminders.set(times: ["08:00", "20:00"])
        center.seed("someone.else")
        let asked = center.authorizationRequests

        let granted = await reminders.set(times: [])
        XCTAssertTrue(granted)
        XCTAssertEqual(center.authorizationRequests, asked)
        XCTAssertEqual(center.pendingIDs, ["someone.else"], "only the app's reminders go")

        await reminders.topUp()
        XCTAssertEqual(center.pendingIDs, ["someone.else"], "the saved times are cleared too")
    }

    func testDeniedPermissionSchedulesNothing() async {
        center.grant = false
        let granted = await reminders.set(times: ["08:00", "20:00"])
        XCTAssertFalse(granted)
        XCTAssertTrue(center.added.isEmpty)
        await reminders.topUp()
        XCTAssertTrue(center.added.isEmpty, "the times are not saved")
    }

    func testSetReplacesEarlierReminders() async {
        _ = await reminders.set(times: ["08:00", "20:00"])
        _ = await reminders.set(times: ["09:15", "21:00"])
        XCTAssertEqual(center.pendingIDs.count, 14)
        XCTAssertEqual(center.components("afo.reminder.2026-12-18.1")?.hour, 9)
        XCTAssertEqual(center.components("afo.reminder.2026-12-18.1")?.minute, 15)
    }

    // MARK: The seven days and the top-up

    func testSevenDaysOfIDsSkippingTimesThatHavePassed() async {
        clock = tenAM
        _ = await reminders.set(times: ["08:00", "20:00"])
        XCTAssertEqual(center.pendingIDs, (ids(1, days: 19...24) + ids(2, days: 18...24)).sorted())
    }

    func testTopUpIsIdempotentAndRollsForward() async {
        _ = await reminders.set(times: ["08:00", "20:00"])
        let added = center.added.count
        await reminders.topUp()
        await reminders.topUp()
        XCTAssertEqual(center.added.count, added, "nothing is added twice")

        // Two days on, the delivered ones are gone and two new days come in.
        clock = HealthFixture.local(2026, 12, 20, 7, 0)
        for id in ids(1, days: 18...19) + ids(2, days: 18...19) { center.removePendingNotificationRequests(withIdentifiers: [id]) }
        await reminders.topUp()
        XCTAssertEqual(center.pendingIDs, (ids(1, days: 20...26) + ids(2, days: 20...26)).sorted())
        XCTAssertEqual(center.added.count, added + 4)
    }

    func testTopUpDoesNotBringBackTodayAfterALog() async {
        _ = await reminders.set(times: ["08:00", "20:00"])
        clock = tenAM
        reminders.loggedToday(now: tenAM)
        await reminders.topUp()
        XCTAssertFalse(center.pendingIDs.contains("afo.reminder.2026-12-18.2"))

        clock = HealthFixture.local(2026, 12, 19, 7, 0)
        await reminders.topUp()
        XCTAssertTrue(center.pendingIDs.contains("afo.reminder.2026-12-19.1"), "a new day schedules again")
        XCTAssertTrue(center.pendingIDs.contains("afo.reminder.2026-12-25.2"))
    }

    // MARK: Apple sign-in mapping

    func testAppleCancelMapsToCancelled() {
        XCTAssertEqual(AppleSignIn.bridgeError(for: ASAuthorizationError(.canceled)), .cancelled)
        XCTAssertEqual(AppleSignIn.bridgeError(for: NSError(domain: ASAuthorizationError.errorDomain, code: ASAuthorizationError.canceled.rawValue)), .cancelled)
        XCTAssertEqual(AppleSignIn.bridgeError(for: ASAuthorizationError(.failed)), AppleSignIn.failed)
        XCTAssertEqual(AppleSignIn.bridgeError(for: NSError(domain: "other", code: 1001)), AppleSignIn.failed)
        XCTAssertNotEqual(AppleSignIn.failed.message, "cancelled")
    }

    func testAppleTokensAreDecodedAsUTF8() throws {
        let result = try AppleSignIn.tokens(identityToken: Data("eyJ.token".utf8), authorizationCode: Data("c0de".utf8))
        XCTAssertEqual(result, ["id_token": "eyJ.token", "code": "c0de"])
        XCTAssertThrowsError(try AppleSignIn.tokens(identityToken: nil, authorizationCode: Data("c".utf8)))
        XCTAssertThrowsError(try AppleSignIn.tokens(identityToken: Data("t".utf8), authorizationCode: Data([0xff, 0xfe])))
    }
}
