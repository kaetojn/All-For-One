import Foundation
import UIKit
import UserNotifications
import os

/// What `Reminders` uses from `UNUserNotificationCenter`, so tests can stand in for it.
protocol NotificationScheduling: AnyObject {
    func requestAuthorization(options: UNAuthorizationOptions) async throws -> Bool
    func add(_ request: UNNotificationRequest) async throws
    func pendingNotificationRequests() async -> [UNNotificationRequest]
    func removePendingNotificationRequests(withIdentifiers identifiers: [String])
}

extension UNUserNotificationCenter: NotificationScheduling {}

/// The two daily reminders, scheduled on the phone.
///
/// Each reminder is a one-off notification for one day and slot, `afo.reminder.<yyyy-MM-dd>.<slot>`,
/// for today and the next six days. They are topped up on launch and on every return to the foreground,
/// so logging something can cancel just today's.
@MainActor
final class Reminders {
    static let prefix = "afo.reminder."
    static let daysAhead = 7

    /// Slot 1 is the workout nudge, slot 2 the evening check-in, as on the web.
    private static let copy: [(title: String, body: String)] = [
        ("All For One", "Your workout is ready when you are."),
        ("All For One", "Quick check-in: log today's weight and food."),
    ]

    private static let timesKey = "afo.reminders.times"
    private static let loggedKey = "afo.reminders.loggedDay"

    private let center: NotificationScheduling
    private let defaults: UserDefaults
    private let calendar: Calendar
    private let now: () -> Date
    private var observer: NSObjectProtocol?
    private let log = Logger(subsystem: "com.kaetojn.allforone", category: "reminders")

    init(center: NotificationScheduling, defaults: UserDefaults = .standard,
         calendar: Calendar = .autoupdatingCurrent, now: @escaping () -> Date = Date.init) {
        self.center = center
        self.defaults = defaults
        self.calendar = calendar
        self.now = now
    }

    /// Adds `reminders.set` and `reminders.loggedToday` to the bridge.
    func register(on bridge: Bridge) {
        bridge.handle("reminders.set") { [weak self] args in
            guard let list = args["times"] as? [Any] else { throw BridgeError.failed }
            guard let self else { return ["granted": false] }
            return ["granted": await self.set(times: list.map { $0 as? String ?? "" })]
        }
        bridge.handle("reminders.loggedToday") { [weak self] _ in
            guard let self else { return nil }
            self.loggedToday(now: self.now())
            return nil
        }
    }

    /// Tops up on each return to the foreground. Call once, in the app.
    func observeForeground() {
        guard observer == nil else { return }
        observer = NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                Task { await self.topUp() }
            }
        }
    }

    // MARK: Setting

    /// Sets the daily times, `['HH:MM', 'HH:MM']` by slot. Entries that aren't a valid time are skipped.
    /// No valid time turns reminders off without asking for permission and returns true.
    /// Otherwise asks for permission, returns false (scheduling nothing) if it is refused, and replaces
    /// every pending reminder.
    func set(times: [String]) async -> Bool {
        let slots = Array(times.prefix(Self.copy.count))
        guard slots.contains(where: { Self.parse($0) != nil }) else {
            defaults.removeObject(forKey: Self.timesKey)
            defaults.removeObject(forKey: Self.loggedKey)
            await removeAll()
            return true
        }

        let granted: Bool
        do {
            granted = try await center.requestAuthorization(options: [.alert, .sound])
        } catch {
            log.error("Notification permission request failed: \(error.localizedDescription, privacy: .public)")
            granted = false
        }
        guard granted else { return false }

        defaults.set(slots.map { Self.parse($0) == nil ? "" : $0 }, forKey: Self.timesKey)
        await removeAll()
        await topUp()
        return true
    }

    /// Something was logged today: today's remaining reminders go, tomorrow's stay.
    func loggedToday(now: Date) {
        let day = dayString(now)
        defaults.set(day, forKey: Self.loggedKey)
        center.removePendingNotificationRequests(withIdentifiers: (1...Self.copy.count).map { Self.id(day: day, slot: $0) })
    }

    // MARK: Topping up

    /// Schedules whatever is missing from the next seven days at the saved times. Safe to call any number of times.
    func topUp() async {
        guard let saved = defaults.stringArray(forKey: Self.timesKey) else { return }
        let current = now()
        let today = calendar.startOfDay(for: current)
        let loggedDay = defaults.string(forKey: Self.loggedKey)
        let pending = Set(await center.pendingNotificationRequests().map(\.identifier))

        for offset in 0..<Self.daysAhead {
            guard let day = calendar.date(byAdding: .day, value: offset, to: today) else { continue }
            let dayText = dayString(day)
            if dayText == loggedDay { continue }
            let ymd = calendar.dateComponents([.year, .month, .day], from: day)

            for (index, text) in saved.prefix(Self.copy.count).enumerated() {
                guard let (hour, minute) = Self.parse(text) else { continue }
                let slot = index + 1
                let id = Self.id(day: dayText, slot: slot)
                if pending.contains(id) { continue }

                var when = ymd
                when.hour = hour
                when.minute = minute
                guard let fire = calendar.date(from: when), fire > current else { continue }

                let content = UNMutableNotificationContent()
                content.title = Self.copy[index].title
                content.body = Self.copy[index].body
                content.sound = .default
                let trigger = UNCalendarNotificationTrigger(dateMatching: when, repeats: false)
                do {
                    try await center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
                } catch {
                    log.error("Could not schedule a reminder: \(error.localizedDescription, privacy: .public)")
                }
            }
        }
        #if DEBUG
        let ids = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(Self.prefix) }.sorted()
        log.notice("Pending reminders: \(ids.joined(separator: " "), privacy: .public)")
        #endif
    }

    // MARK: Helpers

    private func removeAll() async {
        let ids = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(Self.prefix) }
        if !ids.isEmpty { center.removePendingNotificationRequests(withIdentifiers: ids) }
    }

    private func dayString(_ date: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    static func id(day: String, slot: Int) -> String {
        "\(prefix)\(day).\(slot)"
    }

    /// `HH:MM` from 00:00 to 23:59, exactly five characters.
    static func parse(_ text: String) -> (Int, Int)? {
        let chars = Array(text.utf8)
        guard chars.count == 5, chars[2] == UInt8(ascii: ":") else { return nil }
        let digits = [chars[0], chars[1], chars[3], chars[4]]
        guard digits.allSatisfy({ $0 >= UInt8(ascii: "0") && $0 <= UInt8(ascii: "9") }) else { return nil }
        let d = digits.map { Int($0 - UInt8(ascii: "0")) }
        let hour = d[0] * 10 + d[1], minute = d[2] * 10 + d[3]
        guard hour < 24, minute < 60 else { return nil }
        return (hour, minute)
    }
}
