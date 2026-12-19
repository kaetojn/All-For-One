import Foundation
import HealthKit
import UIKit
import os

/// What the app remembers about Health between launches, in UserDefaults.
///
/// The deletion anchor and the last-sync time are written as *pending* when a payload is built,
/// and only become the real values when the page says the server accepted that payload,
/// so a failed POST sends the same deletions again next time.
final class HealthSyncStore {
    let defaults: UserDefaults

    private enum Key {
        static let connected = "health.connected"
        static let lastSync = "health.lastSync"
        static let anchor = "health.anchor"
        static let pendingAnchor = "health.pendingAnchor"
        static let pendingLastSync = "health.pendingLastSync"
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    /// The user has answered Health's permission sheet.
    var connected: Bool {
        get { defaults.bool(forKey: Key.connected) }
        set { defaults.set(newValue, forKey: Key.connected) }
    }

    var lastSync: Date? {
        get { defaults.object(forKey: Key.lastSync) as? Date }
        set { defaults.set(newValue, forKey: Key.lastSync) }
    }

    /// An archived `HKQueryAnchor` for the deleted-workouts query.
    var anchor: Data? {
        get { defaults.data(forKey: Key.anchor) }
        set { defaults.set(newValue, forKey: Key.anchor) }
    }

    var pendingAnchor: Data? {
        get { defaults.data(forKey: Key.pendingAnchor) }
        set { defaults.set(newValue, forKey: Key.pendingAnchor) }
    }

    var pendingLastSync: Date? {
        get { defaults.object(forKey: Key.pendingLastSync) as? Date }
        set { defaults.set(newValue, forKey: Key.pendingLastSync) }
    }
}

/// Builds the `POST /api/health/sync` payload from what Health holds.
///
/// Everything the server would refuse is filtered out here, because the server refuses a whole
/// payload for one bad value: one odd sample must never break a sync.
struct HealthSync {
    let store: HealthSyncStore
    var calendar: Calendar = .current

    /// The server's limits.
    static let maxDays = 400, maxWeights = 400, maxWorkouts = 1000, maxDeleted = 1000
    static let maxSteps = 1_000_000.0, maxKcal = 100_000.0, maxExerciseMinutes = 1440.0
    static let kgRange = 25.0...400.0
    static let maxWorkoutLength: TimeInterval = 24 * 3600

    /// Where a sync starts: 30 days back the first time; after that the last sync, with the last 7 days
    /// always sent again. Always the start of a local day, so a day's totals are never partial.
    func windowStart(now: Date, lastSync: Date?) -> Date {
        let thirtyDays = calendar.date(byAdding: .day, value: -30, to: now)!
        let sevenDays = calendar.date(byAdding: .day, value: -7, to: now)!
        let start = lastSync.map { min($0, sevenDays) } ?? thirtyDays
        return calendar.startOfDay(for: start)
    }

    /// The payload for everything from the window start to `now`. Records the new deletion anchor
    /// and `now` as pending; `commit(at:)` makes them stick.
    func payload(now: Date, lastSync: Date?, reader: HealthReader) async throws -> [String: Any] {
        let from = windowStart(now: now, lastSync: lastSync)
        let days = try await reader.dailyTotals(from: from, to: now, calendar: calendar)
        let weights = try await reader.weights(from: from, to: now)
        let workouts = try await reader.workouts(from: from, to: now)
        let (deleted, anchor) = try await reader.deletedWorkoutIDs(since: store.anchor)

        store.pendingAnchor = anchor
        store.pendingLastSync = now

        return [
            "days": dayRows(days),
            "weights": weightRows(weights),
            "workouts": workoutRows(workouts),
            "deleted_workouts": Array(deleted.filter { !$0.isEmpty && $0.count <= 100 }.suffix(Self.maxDeleted)),
        ]
    }

    /// The page says the server accepted a sync: the pending anchor and time become the real ones.
    /// `at` (the server's time) is only used if no payload is pending.
    func commit(at: Date?) {
        if let anchor = store.pendingAnchor { store.anchor = anchor }
        if let time = store.pendingLastSync ?? at { store.lastSync = time }
        store.pendingAnchor = nil
        store.pendingLastSync = nil
    }

    // MARK: Rows

    private func dayRows(_ days: [DayTotals]) -> [[String: Any]] {
        var byDate: [String: [String: Any]] = [:]
        for d in days {
            var row: [String: Any] = [:]
            if let v = Self.count(d.steps, max: Self.maxSteps) { row["steps"] = v }
            if let v = Self.count(d.activeKcal, max: Self.maxKcal) { row["active_kcal"] = v }
            if let v = Self.count(d.exerciseMinutes, max: Self.maxExerciseMinutes) { row["exercise_minutes"] = v }
            guard !row.isEmpty else { continue }
            let date = Self.dayString(d.day, calendar: calendar)
            row["date"] = date
            byDate[date] = row
        }
        return byDate.keys.sorted().suffix(Self.maxDays).map { byDate[$0]! }
    }

    /// The latest good weigh-in for each local date.
    private func weightRows(_ samples: [WeightSample]) -> [[String: Any]] {
        var latest: [String: WeightSample] = [:]
        for s in samples {
            guard s.kg.isFinite else { continue }
            let kg = (s.kg * 100).rounded() / 100
            guard Self.kgRange.contains(kg) else { continue }
            let date = Self.dayString(s.date, calendar: calendar)
            if let current = latest[date], current.date > s.date { continue }
            latest[date] = WeightSample(date: s.date, kg: kg)
        }
        return latest.keys.sorted().suffix(Self.maxWeights).map { ["date": $0, "kg": latest[$0]!.kg] }
    }

    private func workoutRows(_ samples: [WorkoutSample]) -> [[String: Any]] {
        let good = samples.filter { w in
            let length = w.end.timeIntervalSince(w.start)
            return !w.uuid.isEmpty && w.uuid.count <= 100 && length > 0 && length <= Self.maxWorkoutLength
        }
        return good.sorted { $0.start < $1.start }.suffix(Self.maxWorkouts).map { w in
            var row: [String: Any] = [
                "uuid": w.uuid,
                "activity": ActivitySlug.from(w.type),
                "start": Self.isoString(w.start),
                "end": Self.isoString(w.end),
            ]
            if let kcal = Self.count(w.kcal, max: Self.maxKcal) { row["kcal"] = kcal }
            return row
        }
    }

    // MARK: Formatting

    /// A whole, non-negative number no bigger than the server takes, or nil.
    static func count(_ value: Double?, max: Double) -> Int? {
        guard let value, value.isFinite, value >= 0 else { return nil }
        let rounded = value.rounded()
        return rounded <= max ? Int(rounded) : nil
    }

    /// `YYYY-MM-DD` for the local day `date` falls on, in the calendar's time zone. Written with the
    /// Gregorian calendar, so a phone set to another calendar still sends the server's kind of date.
    static func dayString(_ date: Date, calendar: Calendar) -> String {
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = calendar.timeZone
        let c = gregorian.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }

    /// ISO 8601 in UTC with a `Z`, to the second.
    static func isoString(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        f.timeZone = TimeZone(identifier: "UTC")
        return f.string(from: date)
    }
}

/// Connects Health to the page: answers `health.status`, `health.connect` and `health.synced`,
/// and sends the `afo-health` event after connecting, once the page has first loaded, and on each
/// return to the foreground, while connected. The page posts it with the session cookie (or drops it
/// when signed out; the app can't tell, so it sends regardless).
@MainActor
final class HealthCoordinator {
    private let bridge: Bridge
    private let reader: HealthReader
    private let access: HealthAccess
    private let store: HealthSyncStore
    private let sync: HealthSync
    private let now: () -> Date
    private let debounce: TimeInterval
    private var pageReady = false
    private var observer: NSObjectProtocol?
    private let log = Logger(subsystem: "com.kaetojn.allforone", category: "health")

    /// The latest scheduled send. A new trigger replaces it, so triggers close together send once.
    private(set) var emitTask: Task<Void, Never>?

    init(bridge: Bridge, reader: HealthReader, access: HealthAccess, store: HealthSyncStore = HealthSyncStore(),
         calendar: Calendar = .current, now: @escaping () -> Date = Date.init, debounce: TimeInterval = 1) {
        self.bridge = bridge
        self.reader = reader
        self.access = access
        self.store = store
        self.sync = HealthSync(store: store, calendar: calendar)
        self.now = now
        self.debounce = debounce

        bridge.handle("health.status") { [weak self] _ in
            guard let self else { return ["available": false, "connected": false] }
            let available = self.access.isAvailable
            return ["available": available, "connected": available && self.store.connected]
        }
        bridge.handle("health.connect") { [weak self] _ in
            guard let self else { return ["connected": false] }
            return ["connected": await self.connect()]
        }
        bridge.handle("health.synced") { [weak self] args in
            guard let self else { return nil }
            let at = (args["at"] as? String).flatMap { ISO8601DateFormatter.withFractions.date(from: $0) ?? ISO8601DateFormatter().date(from: $0) }
            self.sync.commit(at: at)
            return nil
        }
    }

    /// Sends on each return to the foreground. Call once, in the app.
    func observeForeground() {
        guard observer == nil else { return }
        observer = NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.appWillEnterForeground() }
        }
    }

    /// The page finished loading. Only the first load sends: later loads are the same session.
    /// It waits a little longer than a foreground does, because the page drops the event until its
    /// first `GET /api/state` has answered.
    func pageDidFinish() {
        guard !pageReady else { return }
        pageReady = true
        schedule(after: debounce * 2)
    }

    func appWillEnterForeground() {
        schedule()
    }

    private func connect() async -> Bool {
        guard access.isAvailable else { return false }
        do {
            try await access.requestAuthorization()
        } catch {
            log.error("Health permission request failed: \(error.localizedDescription, privacy: .public)")
            return false
        }
        store.connected = true
        schedule(after: 0, pageIsUp: true) // the page just asked, so it is loaded
        return true
    }

    private func schedule(after delay: TimeInterval? = nil, pageIsUp: Bool = false) {
        guard pageReady || pageIsUp, store.connected, access.isAvailable else { return }
        emitTask?.cancel()
        let wait = delay ?? debounce
        emitTask = Task { [weak self] in
            if wait > 0 { try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
            guard !Task.isCancelled else { return }
            await self?.send()
        }
    }

    private func send() async {
        do {
            let payload = try await sync.payload(now: now(), lastSync: store.lastSync, reader: reader)
            guard !Task.isCancelled else { return }
            bridge.emit("afo-health", detail: payload)
        } catch {
            log.error("Reading Health failed: \(error.localizedDescription, privacy: .public)")
        }
    }
}

private extension ISO8601DateFormatter {
    static let withFractions: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
}
