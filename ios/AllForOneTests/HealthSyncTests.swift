import HealthKit
import XCTest
@testable import AllForOne

/// Stands in for HealthKit: returns what a test gives it and records the ranges it was asked for.
final class FakeHealthReader: HealthReader {
    var days: [DayTotals] = []
    var weightSamples: [WeightSample] = []
    var workoutSamples: [WorkoutSample] = []
    var deleted: [String] = []
    var nextAnchor: Data? = Data("anchor-2".utf8)
    var failDeleted = false

    private(set) var dailyRange: (Date, Date)?
    private(set) var weightRange: (Date, Date)?
    private(set) var workoutRange: (Date, Date)?
    private(set) var anchorsAsked: [Data?] = []

    func dailyTotals(from: Date, to: Date, calendar: Calendar) async throws -> [DayTotals] {
        dailyRange = (from, to)
        return days
    }

    func weights(from: Date, to: Date) async throws -> [WeightSample] {
        weightRange = (from, to)
        return weightSamples
    }

    func workouts(from: Date, to: Date) async throws -> [WorkoutSample] {
        workoutRange = (from, to)
        return workoutSamples
    }

    func deletedWorkoutIDs(since anchor: Data?) async throws -> ([String], Data?) {
        anchorsAsked.append(anchor)
        if failDeleted { throw NSError(domain: "test", code: 1) }
        return (deleted, nextAnchor)
    }
}

final class FakeHealthAccess: HealthAccess {
    var isAvailable = true
    var fail = false
    private(set) var requests = 0
    func requestAuthorization() async throws {
        requests += 1
        if fail { throw NSError(domain: "test", code: 2) }
    }
}

/// Builders and a fixed clock shared by the Health tests.
enum HealthFixture {
    static let calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "America/Toronto")!
        return c
    }()

    /// 2026-12-18 15:30 in Toronto (20:30 UTC).
    static let now = iso("2026-12-18T20:30:00Z")

    static func iso(_ text: String) -> Date {
        ISO8601DateFormatter().date(from: text)!
    }

    static func local(_ y: Int, _ m: Int, _ d: Int, _ h: Int = 0, _ min: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: min))!
    }

    static func store() -> HealthSyncStore {
        let name = "afo.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return HealthSyncStore(defaults: defaults)
    }
}

final class HealthSyncTests: XCTestCase {
    private let calendar = HealthFixture.calendar
    private let now = HealthFixture.now
    private var reader: FakeHealthReader!
    private var store: HealthSyncStore!
    private var sync: HealthSync!

    override func setUp() {
        super.setUp()
        reader = FakeHealthReader()
        store = HealthFixture.store()
        sync = HealthSync(store: store, calendar: calendar)
    }

    // MARK: The window

    func testTheFirstSyncCoversThirtyDays() async throws {
        _ = try await sync.payload(now: now, lastSync: nil, reader: reader)
        let start = HealthFixture.local(2026, 11, 18)
        XCTAssertEqual(reader.dailyRange?.0, start)
        XCTAssertEqual(reader.dailyRange?.1, now)
        XCTAssertEqual(reader.weightRange?.0, start)
        XCTAssertEqual(reader.workoutRange?.0, start)
        XCTAssertEqual(reader.workoutRange?.1, now)
    }

    func testARecentLastSyncStillResendsSevenDays() async throws {
        let lastSync = now.addingTimeInterval(-3600)
        _ = try await sync.payload(now: now, lastSync: lastSync, reader: reader)
        XCTAssertEqual(reader.dailyRange?.0, HealthFixture.local(2026, 12, 11))
        XCTAssertEqual(reader.workoutRange?.0, HealthFixture.local(2026, 12, 11))
    }

    func testAnOlderLastSyncStartsAtTheStartOfThatDay() async throws {
        let lastSync = HealthFixture.local(2026, 12, 2, 18, 45)
        _ = try await sync.payload(now: now, lastSync: lastSync, reader: reader)
        XCTAssertEqual(reader.dailyRange?.0, HealthFixture.local(2026, 12, 2))
        XCTAssertEqual(reader.weightRange?.0, HealthFixture.local(2026, 12, 2))
    }

    func testWeightsFromIsTheWindowStartDate() async throws {
        let first = try await sync.payload(now: now, lastSync: nil, reader: reader)
        XCTAssertEqual(first["weights_from"] as? String, "2026-11-18")
        let later = try await sync.payload(now: now, lastSync: HealthFixture.local(2026, 12, 2, 18, 45), reader: reader)
        XCTAssertEqual(later["weights_from"] as? String, "2026-12-02")
        XCTAssertEqual(later["weights_from"] as? String, HealthSync.dayString(reader.weightRange!.0, calendar: calendar))
    }

    // MARK: Days

    func testDaysAreRoundedAndDatedByTheDeviceCalendar() async throws {
        reader.days = [
            DayTotals(day: HealthFixture.local(2026, 12, 17), steps: 8421.6, activeKcal: 512.2, exerciseMinutes: 33.5),
            DayTotals(day: HealthFixture.local(2026, 12, 18), steps: 1200, activeKcal: nil, exerciseMinutes: nil),
        ]
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        let days = p["days"] as! [[String: Any]]
        XCTAssertEqual(days.count, 2)
        XCTAssertEqual(days[0]["date"] as? String, "2026-12-17")
        XCTAssertEqual(days[0]["steps"] as? Int, 8422)
        XCTAssertEqual(days[0]["active_kcal"] as? Int, 512)
        XCTAssertEqual(days[0]["exercise_minutes"] as? Int, 34)
        XCTAssertEqual(days[1]["date"] as? String, "2026-12-18")
        XCTAssertEqual(days[1]["steps"] as? Int, 1200)
        XCTAssertNil(days[1]["active_kcal"])
        XCTAssertNil(days[1]["exercise_minutes"])
    }

    func testOddDayValuesAreLeftOutAndEmptyDaysDropped() async throws {
        reader.days = [
            DayTotals(day: HealthFixture.local(2026, 12, 16), steps: -5, activeKcal: .nan, exerciseMinutes: 2000),
            DayTotals(day: HealthFixture.local(2026, 12, 17), steps: -1, activeKcal: 300, exerciseMinutes: .infinity),
        ]
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        let days = p["days"] as! [[String: Any]]
        XCTAssertEqual(days.count, 1)
        XCTAssertEqual(days[0]["date"] as? String, "2026-12-17")
        XCTAssertEqual(days[0]["active_kcal"] as? Int, 300)
        XCTAssertNil(days[0]["steps"])
        XCTAssertNil(days[0]["exercise_minutes"])
    }

    func testDaysAreCappedKeepingTheNewest() async throws {
        let start = HealthFixture.local(2025, 1, 1)
        reader.days = (0..<450).map { DayTotals(day: calendar.date(byAdding: .day, value: $0, to: start)!, steps: 100, activeKcal: nil, exerciseMinutes: nil) }
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        let days = p["days"] as! [[String: Any]]
        XCTAssertEqual(days.count, 400)
        let dates = Set(days.compactMap { $0["date"] as? String })
        XCTAssertFalse(dates.contains("2025-01-01"))
        XCTAssertTrue(dates.contains(HealthSync.dayString(calendar.date(byAdding: .day, value: 449, to: start)!, calendar: calendar)))
    }

    // MARK: Weights

    func testOnlyTheLatestWeightPerLocalDateIsSentInKg() async throws {
        reader.weightSamples = [
            WeightSample(date: HealthFixture.local(2026, 12, 17, 7), kg: 83.0),
            WeightSample(date: HealthFixture.local(2026, 12, 17, 21), kg: 82.4),
            WeightSample(date: HealthFixture.local(2026, 12, 17, 12), kg: 82.9),
            // 23:30 in Toronto is the next day in UTC: it still belongs to the 17th.
            WeightSample(date: HealthFixture.local(2026, 12, 17, 23, 30), kg: 82.6),
            WeightSample(date: HealthFixture.local(2026, 12, 18, 6), kg: 82.1),
        ]
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        let weights = (p["weights"] as! [[String: Any]]).sorted { ($0["date"] as! String) < ($1["date"] as! String) }
        XCTAssertEqual(weights.count, 2)
        XCTAssertEqual(weights[0]["date"] as? String, "2026-12-17")
        XCTAssertEqual(weights[0]["kg"] as? Double, 82.6)
        XCTAssertEqual(weights[1]["date"] as? String, "2026-12-18")
        XCTAssertEqual(weights[1]["kg"] as? Double, 82.1)
    }

    func testWeightsOutsideTheServersRangeAreDropped() async throws {
        reader.weightSamples = [
            WeightSample(date: HealthFixture.local(2026, 12, 15, 8), kg: 24.9),
            WeightSample(date: HealthFixture.local(2026, 12, 16, 8), kg: 400.5),
            WeightSample(date: HealthFixture.local(2026, 12, 17, 8), kg: .nan),
            WeightSample(date: HealthFixture.local(2026, 12, 18, 8), kg: 25),
        ]
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        let weights = p["weights"] as! [[String: Any]]
        XCTAssertEqual(weights.count, 1)
        XCTAssertEqual(weights[0]["date"] as? String, "2026-12-18")
    }

    func testAnOddLaterWeighInDoesNotHideAGoodOneThatDay() async throws {
        reader.weightSamples = [
            WeightSample(date: HealthFixture.local(2026, 12, 17, 8), kg: 82.4),
            WeightSample(date: HealthFixture.local(2026, 12, 17, 9), kg: 1.2),
        ]
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        let weights = p["weights"] as! [[String: Any]]
        XCTAssertEqual(weights.count, 1)
        XCTAssertEqual(weights[0]["kg"] as? Double, 82.4)
    }

    // MARK: Workouts

    func testWorkoutsCarryISOTimesAndTheSlug() async throws {
        reader.workoutSamples = [
            WorkoutSample(uuid: "A1B2", type: .walking, start: HealthFixture.iso("2026-12-18T07:02:00Z"), end: HealthFixture.iso("2026-12-18T07:41:00Z"), kcal: 160.4),
            WorkoutSample(uuid: "C3D4", type: .traditionalStrengthTraining, start: HealthFixture.iso("2026-12-17T18:00:00Z"), end: HealthFixture.iso("2026-12-17T18:45:30Z"), kcal: nil),
        ]
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        let workouts = p["workouts"] as! [[String: Any]]
        XCTAssertEqual(workouts.count, 2)
        let walk = workouts.first { $0["uuid"] as? String == "A1B2" }!
        XCTAssertEqual(walk["activity"] as? String, "walking")
        XCTAssertEqual(walk["start"] as? String, "2026-12-18T07:02:00Z")
        XCTAssertEqual(walk["end"] as? String, "2026-12-18T07:41:00Z")
        XCTAssertEqual(walk["kcal"] as? Int, 160)
        let lift = workouts.first { $0["uuid"] as? String == "C3D4" }!
        XCTAssertEqual(lift["activity"] as? String, "strength")
        XCTAssertEqual(lift["end"] as? String, "2026-12-17T18:45:30Z")
        XCTAssertNil(lift["kcal"])
    }

    func testWorkoutsTheServerWouldRefuseAreDropped() async throws {
        let t = HealthFixture.iso("2026-12-17T10:00:00Z")
        reader.workoutSamples = [
            WorkoutSample(uuid: "same", type: .running, start: t, end: t, kcal: 10),
            WorkoutSample(uuid: "backwards", type: .running, start: t, end: t.addingTimeInterval(-60), kcal: 10),
            WorkoutSample(uuid: "too-long", type: .hiking, start: t, end: t.addingTimeInterval(24 * 3600 + 1), kcal: 10),
            WorkoutSample(uuid: "", type: .running, start: t, end: t.addingTimeInterval(600), kcal: 10),
            WorkoutSample(uuid: "day", type: .hiking, start: t, end: t.addingTimeInterval(24 * 3600), kcal: -4),
        ]
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        let workouts = p["workouts"] as! [[String: Any]]
        XCTAssertEqual(workouts.map { $0["uuid"] as? String }, ["day"])
        XCTAssertNil(workouts[0]["kcal"], "a negative kcal is left out, the workout is kept")
    }

    func testAWorkoutInsideOneSecondIsDroppedAndTheRestKept() async throws {
        let second = HealthFixture.iso("2026-12-17T10:00:00Z").timeIntervalSince1970
        reader.workoutSamples = [
            WorkoutSample(uuid: "blip", type: .running, start: Date(timeIntervalSince1970: second + 0.2), end: Date(timeIntervalSince1970: second + 0.8), kcal: 1),
            // 24 h and 0.5 s of real time, but exactly 24 h in the whole seconds sent: kept.
            WorkoutSample(uuid: "day", type: .hiking, start: Date(timeIntervalSince1970: second + 0.9), end: Date(timeIntervalSince1970: second + 86400.4), kcal: 1),
            // Under 24 h of real time, but over 24 h in the whole seconds sent: dropped.
            WorkoutSample(uuid: "over", type: .hiking, start: Date(timeIntervalSince1970: second + 0.9), end: Date(timeIntervalSince1970: second + 86401.1), kcal: 1),
            WorkoutSample(uuid: "walk", type: .walking, start: Date(timeIntervalSince1970: second + 0.5), end: Date(timeIntervalSince1970: second + 1.1), kcal: 1),
        ]
        reader.days = [DayTotals(day: HealthFixture.local(2026, 12, 17), steps: 10, activeKcal: nil, exerciseMinutes: nil)]
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        let workouts = p["workouts"] as! [[String: Any]]
        XCTAssertEqual(Set(workouts.compactMap { $0["uuid"] as? String }), ["day", "walk"])
        for w in workouts {
            XCTAssertLessThan(w["start"] as! String, w["end"] as! String)
        }
        XCTAssertEqual((p["days"] as? [Any])?.count, 1)
    }

    func testDatesAreGregorianWhateverThePhonesCalendar() {
        let date = HealthFixture.local(2026, 12, 18, 23, 30)
        for id in [Calendar.Identifier.buddhist, .japanese, .islamicUmmAlQura] {
            var c = Calendar(identifier: id)
            c.timeZone = HealthFixture.calendar.timeZone
            XCTAssertEqual(HealthSync.dayString(date, calendar: c), "2026-12-18", "\(id)")
        }
    }

    func testWorkoutsAreCappedKeepingTheNewest() async throws {
        let base = HealthFixture.iso("2026-01-01T10:00:00Z")
        reader.workoutSamples = (0..<1100).map {
            let start = base.addingTimeInterval(Double($0) * 3600 * 6)
            return WorkoutSample(uuid: "w\($0)", type: .running, start: start, end: start.addingTimeInterval(1800), kcal: 100)
        }
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        let ids = Set((p["workouts"] as! [[String: Any]]).compactMap { $0["uuid"] as? String })
        XCTAssertEqual(ids.count, 1000)
        XCTAssertFalse(ids.contains("w0"))
        XCTAssertTrue(ids.contains("w1099"))
    }

    // MARK: Deletions and the pending anchor

    func testDeletedIDsAreIncluded() async throws {
        reader.deleted = ["C3D4", "E5F6"]
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        XCTAssertEqual(p["deleted_workouts"] as? [String], ["C3D4", "E5F6"])
    }

    func testTheDeletionQueryStartsFromTheCommittedAnchor() async throws {
        store.anchor = Data("anchor-1".utf8)
        _ = try await sync.payload(now: now, lastSync: nil, reader: reader)
        XCTAssertEqual(reader.anchorsAsked, [Data("anchor-1".utf8)])
    }

    func testTheAnchorAndLastSyncAreOnlyCommittedWhenThePageSaysTheServerAcceptedIt() async throws {
        store.anchor = Data("anchor-1".utf8)
        let first = try await sync.payload(now: now, lastSync: nil, reader: reader)
        XCTAssertNotNil(first["sync_id"] as? String)
        XCTAssertEqual(store.anchor, Data("anchor-1".utf8))
        XCTAssertNil(store.lastSync)
        XCTAssertEqual(store.pendingAnchor, Data("anchor-2".utf8))
        XCTAssertEqual(store.pendingLastSync, now)

        // The POST failed: the next payload asks again from the old anchor, so the deletions are sent again.
        let second = try await sync.payload(now: now.addingTimeInterval(60), lastSync: nil, reader: reader)
        XCTAssertEqual(reader.anchorsAsked, [Data("anchor-1".utf8), Data("anchor-1".utf8)])
        XCTAssertNotEqual(first["sync_id"] as? String, second["sync_id"] as? String)

        XCTAssertTrue(sync.commit(id: second["sync_id"] as? String))
        XCTAssertEqual(store.anchor, Data("anchor-2".utf8))
        XCTAssertEqual(store.lastSync, now.addingTimeInterval(60), "the last sync is when the data was read")
        XCTAssertNil(store.pendingAnchor)
        XCTAssertNil(store.pendingLastSync)
        XCTAssertNil(store.pendingSyncID)
    }

    func testAnAnswerForAnOlderPayloadIsIgnored() async throws {
        store.anchor = Data("anchor-1".utf8)
        let first = try await sync.payload(now: now, lastSync: nil, reader: reader)
        reader.nextAnchor = Data("anchor-3".utf8)
        let second = try await sync.payload(now: now.addingTimeInterval(60), lastSync: nil, reader: reader)

        // A's POST comes back after B was built: it must not commit B's anchor.
        XCTAssertFalse(sync.commit(id: first["sync_id"] as? String))
        XCTAssertEqual(store.anchor, Data("anchor-1".utf8))
        XCTAssertNil(store.lastSync)
        XCTAssertEqual(store.pendingAnchor, Data("anchor-3".utf8))

        XCTAssertTrue(sync.commit(id: second["sync_id"] as? String))
        XCTAssertEqual(store.anchor, Data("anchor-3".utf8))
        XCTAssertEqual(store.lastSync, now.addingTimeInterval(60))
    }

    func testAnAnswerWithNoIDOrNothingPendingChangesNothing() async throws {
        XCTAssertFalse(sync.commit(id: "nothing-pending"))
        XCTAssertNil(store.lastSync)
        _ = try await sync.payload(now: now, lastSync: nil, reader: reader)
        XCTAssertFalse(sync.commit(id: nil))
        XCTAssertNil(store.lastSync)
        XCTAssertNil(store.anchor)
    }

    func testTheStoreKeepsItsValues() {
        store.connected = true
        store.lastSync = now
        store.anchor = Data([1, 2, 3])
        let again = HealthSyncStore(defaults: store.defaults)
        XCTAssertTrue(again.connected)
        XCTAssertEqual(again.lastSync, now)
        XCTAssertEqual(again.anchor, Data([1, 2, 3]))
    }

    func testResetForgetsEverythingAndIsSafeToRepeat() {
        store.connected = true
        store.lastSync = now
        store.anchor = Data([1])
        store.pendingAnchor = Data([2])
        store.pendingLastSync = now
        store.pendingSyncID = "S"
        store.reset()
        store.reset()
        let again = HealthSyncStore(defaults: store.defaults)
        XCTAssertFalse(again.connected)
        XCTAssertNil(again.lastSync)
        XCTAssertNil(again.anchor)
        XCTAssertNil(again.pendingAnchor)
        XCTAssertNil(again.pendingLastSync)
        XCTAssertNil(again.pendingSyncID)
    }

    func testThePayloadIsJSON() async throws {
        reader.days = [DayTotals(day: HealthFixture.local(2026, 12, 18), steps: 10, activeKcal: 1, exerciseMinutes: 1)]
        reader.weightSamples = [WeightSample(date: HealthFixture.local(2026, 12, 18, 7), kg: 82.44)]
        reader.workoutSamples = [WorkoutSample(uuid: "A", type: .yoga, start: HealthFixture.iso("2026-12-18T07:00:00Z"), end: HealthFixture.iso("2026-12-18T08:00:00Z"), kcal: 90)]
        reader.deleted = ["B"]
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        XCTAssertTrue(JSONSerialization.isValidJSONObject(p))
        XCTAssertEqual(Set(p.keys), ["sync_id", "days", "weights", "weights_from", "workouts", "deleted_workouts"])
    }

    func testAnEmptyStoreGivesAnEmptyButValidPayload() async throws {
        let p = try await sync.payload(now: now, lastSync: nil, reader: reader)
        XCTAssertEqual((p["days"] as? [Any])?.count, 0)
        XCTAssertEqual((p["weights"] as? [Any])?.count, 0)
        XCTAssertEqual((p["workouts"] as? [Any])?.count, 0)
        XCTAssertEqual((p["deleted_workouts"] as? [Any])?.count, 0)
    }
}

/// The bridge side: status, connect, synced and when the `afo-health` event goes out.
@MainActor
final class HealthCoordinatorTests: XCTestCase {
    private let site = URL(string: "https://all-for-one.kaetojn.workers.dev")!
    private var origin: Bridge.Origin { Bridge.Origin(url: site)! }
    private var bridge: Bridge!
    private var page: Page!
    private var reader: FakeHealthReader!
    private var access: FakeHealthAccess!
    private var store: HealthSyncStore!
    private var health: HealthCoordinator!

    override func setUp() async throws {
        bridge = Bridge(site: site, keyStore: FakeKeyStore())
        page = Page(bridge: bridge)
        reader = FakeHealthReader()
        access = FakeHealthAccess()
        store = HealthFixture.store()
        health = HealthCoordinator(bridge: bridge, reader: reader, access: access, store: store,
                                   calendar: HealthFixture.calendar, now: { HealthFixture.now }, debounce: 0)
    }

    private func call(_ name: String) async -> String? {
        page.js("window.out = null; afoNative.call('\(name)').then(function (v) { window.out = { ok: v }; }, function (e) { window.out = { err: e.message }; });")
        await page.deliver(to: bridge, from: origin)
        // Sorted keys, so the comparison doesn't depend on dictionary order.
        return page.js("JSON.stringify(window.out, function (k, v) { return v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().reduce(function (o, key) { o[key] = v[key]; return o; }, {}) : v; })").toString()
    }

    private var healthEvents: Int { Int(page.js("window.events.filter(function (e) { return e.type === 'afo-health'; }).length").toInt32()) }

    func testStatusBeforeConnecting() async {
        let out = await call("health.status")
        XCTAssertEqual(out, #"{"ok":{"available":true,"connected":false}}"#)
    }

    func testStatusWhenHealthIsMissing() async {
        access.isAvailable = false
        store.connected = true
        let out = await call("health.status")
        XCTAssertEqual(out, #"{"ok":{"available":false,"connected":false}}"#)
    }

    func testConnectAsksOnceThenSendsTheData() async {
        reader.deleted = ["X"]
        let out = await call("health.connect")
        XCTAssertEqual(out, #"{"ok":{"connected":true}}"#)
        XCTAssertEqual(access.requests, 1)
        XCTAssertTrue(store.connected)
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 1)
        XCTAssertEqual(page.js("JSON.stringify(window.events[0].detail.deleted_workouts)").toString(), #"["X"]"#)
        let status = await call("health.status")
        XCTAssertEqual(status, #"{"ok":{"available":true,"connected":true}}"#)
    }

    func testAFailedRequestLeavesItDisconnected() async {
        access.fail = true
        let out = await call("health.connect")
        XCTAssertEqual(out, #"{"ok":{"connected":false}}"#)
        XCTAssertFalse(store.connected)
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 0)
    }

    func testConnectWithoutHealthSaysNotConnected() async {
        access.isAvailable = false
        let out = await call("health.connect")
        XCTAssertEqual(out, #"{"ok":{"connected":false}}"#)
        XCTAssertEqual(access.requests, 0)
    }

    func testSyncedCommitsThePendingAnchor() async {
        _ = await call("health.connect")
        await health.emitTask?.value
        XCTAssertEqual(store.pendingAnchor, Data("anchor-2".utf8))
        // An answer for some other payload is ignored.
        page.js("afoNative.post('health.synced', { at: '2026-12-18T20:31:05Z', id: 'old' })")
        await page.deliver(to: bridge, from: origin)
        XCTAssertNil(store.anchor)
        // The page echoes the event's sync_id, as public/app.js does.
        page.js("afoNative.post('health.synced', { at: '2026-12-18T20:31:05Z', id: window.events[0].detail.sync_id })")
        await page.deliver(to: bridge, from: origin)
        XCTAssertEqual(store.anchor, Data("anchor-2".utf8))
        XCTAssertEqual(store.lastSync, HealthFixture.now)
    }

    func testResetFromThePageDisconnectsAndForgetsTheSync() async {
        _ = await call("health.connect")
        await health.emitTask?.value
        page.js("afoNative.post('health.synced', { id: window.events[0].detail.sync_id })")
        await page.deliver(to: bridge, from: origin)
        _ = await call("health.connect")
        await health.emitTask?.value
        XCTAssertNotNil(store.pendingSyncID)
        page.js("afoNative.post('health.reset')")
        await page.deliver(to: bridge, from: origin)
        XCTAssertFalse(store.connected)
        XCTAssertNil(store.lastSync)
        XCTAssertNil(store.anchor)
        XCTAssertNil(store.pendingAnchor)
        XCTAssertNil(store.pendingLastSync)
        XCTAssertNil(store.pendingSyncID)
        let status = await call("health.status")
        XCTAssertEqual(status, #"{"ok":{"available":true,"connected":false}}"#)
        // Signed out, the page says it on every load: again is fine, and nothing is sent.
        let again = await call("health.reset")
        XCTAssertEqual(again, #"{"ok":null}"#)
        health.appWillEnterForeground()
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 2)
    }

    func testNothingIsSentBeforeThePageHasLoaded() async {
        store.connected = true
        health.appWillEnterForeground()
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 0)
        health.pageDidFinish()
        health.appWillEnterForeground()
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 1)
    }

    func testAPageLoadAloneSendsNothingTheSignedInPageAsks() async {
        store.connected = true
        health.pageDidFinish()
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 0)
        page.js("afoNative.post('health.ready')")
        await page.deliver(to: bridge, from: origin)
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 1)
        // Signing in again later in the same session sends again.
        page.js("afoNative.post('health.ready')")
        await page.deliver(to: bridge, from: origin)
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 2)
    }

    func testReadyWhileNotConnectedSendsNothing() async {
        health.pageDidFinish()
        page.js("afoNative.post('health.ready')")
        await page.deliver(to: bridge, from: origin)
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 0)
    }

    func testForegroundSendsOnlyWhileConnected() async {
        health.pageDidFinish()
        await health.emitTask?.value
        health.appWillEnterForeground()
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 0)
        store.connected = true
        health.appWillEnterForeground()
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 1)
    }

    func testTriggersCloseTogetherSendOnce() async {
        health = HealthCoordinator(bridge: bridge, reader: reader, access: access, store: store,
                                   calendar: HealthFixture.calendar, now: { HealthFixture.now }, debounce: 0.2)
        store.connected = true
        health.pageDidFinish()
        health.pageIsSignedIn()
        health.appWillEnterForeground()
        health.appWillEnterForeground()
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 1)
    }

    func testAReadErrorSendsNothing() async {
        store.connected = true
        reader.failDeleted = true
        health.pageDidFinish()
        health.appWillEnterForeground()
        await health.emitTask?.value
        XCTAssertEqual(healthEvents, 0)
    }
}
