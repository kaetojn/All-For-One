import Foundation
import HealthKit

/// One local day's totals. `day` is the start of that day in the calendar the reader was given.
struct DayTotals: Equatable {
    var day: Date
    var steps: Double?
    var activeKcal: Double?
    var exerciseMinutes: Double?
}

/// One weigh-in, in kg.
struct WeightSample: Equatable {
    var date: Date
    var kg: Double
}

/// One workout recorded in Health, by any app or the Watch.
struct WorkoutSample: Equatable {
    var uuid: String
    var type: HKWorkoutActivityType
    var start: Date
    var end: Date
    var kcal: Double?
}

/// Reads Health. HealthKit in the app; a fake in tests.
protocol HealthReader {
    func dailyTotals(from: Date, to: Date, calendar: Calendar) async throws -> [DayTotals]
    func weights(from: Date, to: Date) async throws -> [WeightSample]
    func workouts(from: Date, to: Date) async throws -> [WorkoutSample]
    /// Workouts deleted from Health since `anchor` (nil: from the beginning), and the anchor to ask from next time.
    func deletedWorkoutIDs(since anchor: Data?) async throws -> ([String], Data?)
}

/// Whether Health is on this device, and asking for permission to read it.
protocol HealthAccess {
    var isAvailable: Bool { get }
    /// Shows Health's permission sheet. It returns without error once the user has answered,
    /// whatever they chose: HealthKit never says whether reading was allowed.
    func requestAuthorization() async throws
}

/// Health through HealthKit, read-only.
final class HealthKitReader: HealthReader, HealthAccess {
    private let store = HKHealthStore()

    private static let steps = HKQuantityType(.stepCount)
    private static let activeEnergy = HKQuantityType(.activeEnergyBurned)
    private static let exercise = HKQuantityType(.appleExerciseTime)
    private static let bodyMass = HKQuantityType(.bodyMass)

    /// Exactly what the app reads. It never asks to write.
    static let readTypes: Set<HKObjectType> = [steps, activeEnergy, exercise, bodyMass, HKObjectType.workoutType()]

    var isAvailable: Bool { HKHealthStore.isHealthDataAvailable() }

    func requestAuthorization() async throws {
        try await store.requestAuthorization(toShare: [], read: Self.readTypes)
    }

    // MARK: Days

    func dailyTotals(from: Date, to: Date, calendar: Calendar) async throws -> [DayTotals] {
        async let steps = dailySums(Self.steps, unit: .count(), from: from, to: to, calendar: calendar)
        async let kcal = dailySums(Self.activeEnergy, unit: .kilocalorie(), from: from, to: to, calendar: calendar)
        async let minutes = dailySums(Self.exercise, unit: .minute(), from: from, to: to, calendar: calendar)
        let (s, k, m) = try await (steps, kcal, minutes)
        let days = Set(s.keys).union(k.keys).union(m.keys).sorted()
        return days.map { DayTotals(day: $0, steps: s[$0], activeKcal: k[$0], exerciseMinutes: m[$0]) }
    }

    /// Sums per local day, keyed by the start of the day. Days with no samples are left out.
    private func dailySums(_ type: HKQuantityType, unit: HKUnit, from: Date, to: Date, calendar: Calendar) async throws -> [Date: Double] {
        let anchor = calendar.startOfDay(for: from)
        let predicate = HKQuery.predicateForSamples(withStart: anchor, end: to, options: [])
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKStatisticsCollectionQuery(quantityType: type, quantitySamplePredicate: predicate,
                                                    options: .cumulativeSum, anchorDate: anchor,
                                                    intervalComponents: DateComponents(day: 1))
            query.initialResultsHandler = { _, collection, error in
                if let error {
                    // No data of this type at all (or reading was declined) is not a failure.
                    if (error as? HKError)?.code == .errorNoData { return continuation.resume(returning: [:]) }
                    return continuation.resume(throwing: error)
                }
                var sums: [Date: Double] = [:]
                collection?.enumerateStatistics(from: anchor, to: to) { statistics, _ in
                    if let sum = statistics.sumQuantity() {
                        sums[calendar.startOfDay(for: statistics.startDate)] = sum.doubleValue(for: unit)
                    }
                }
                continuation.resume(returning: sums)
            }
            store.execute(query)
        }
    }

    // MARK: Weights and workouts

    func weights(from: Date, to: Date) async throws -> [WeightSample] {
        let samples = try await samples(of: Self.bodyMass, from: from, to: to)
        return samples.compactMap { sample in
            (sample as? HKQuantitySample).map { WeightSample(date: $0.startDate, kg: $0.quantity.doubleValue(for: .gramUnit(with: .kilo))) }
        }
    }

    func workouts(from: Date, to: Date) async throws -> [WorkoutSample] {
        let samples = try await samples(of: HKObjectType.workoutType(), from: from, to: to)
        return samples.compactMap { sample in
            guard let workout = sample as? HKWorkout else { return nil }
            return WorkoutSample(uuid: workout.uuid.uuidString, type: workout.workoutActivityType,
                                 start: workout.startDate, end: workout.endDate, kcal: Self.kcal(of: workout))
        }
    }

    /// The workout's energy: its active-energy statistics, or `totalEnergyBurned` for older recordings.
    private static func kcal(of workout: HKWorkout) -> Double? {
        if let sum = workout.statistics(for: activeEnergy)?.sumQuantity() { return sum.doubleValue(for: .kilocalorie()) }
        return legacyTotalEnergy(of: workout)
    }

    @available(iOS, deprecated: 18.0, message: "Only a fallback for workouts without statistics")
    private static func legacyTotalEnergy(of workout: HKWorkout) -> Double? {
        workout.totalEnergyBurned?.doubleValue(for: .kilocalorie())
    }

    private func samples(of type: HKSampleType, from: Date, to: Date) async throws -> [HKSample] {
        let predicate = HKQuery.predicateForSamples(withStart: from, end: to, options: [])
        let sort = [NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)]
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(sampleType: type, predicate: predicate, limit: HKObjectQueryNoLimit, sortDescriptors: sort) { _, samples, error in
                if let error {
                    if (error as? HKError)?.code == .errorNoData { return continuation.resume(returning: []) }
                    return continuation.resume(throwing: error)
                }
                continuation.resume(returning: samples ?? [])
            }
            store.execute(query)
        }
    }

    // MARK: Deletions

    func deletedWorkoutIDs(since anchor: Data?) async throws -> ([String], Data?) {
        let start = anchor.flatMap { try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: $0) }
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKAnchoredObjectQuery(type: HKObjectType.workoutType(), predicate: nil, anchor: start,
                                              limit: HKObjectQueryNoLimit) { _, _, deleted, newAnchor, error in
                if let error {
                    if (error as? HKError)?.code == .errorNoData { return continuation.resume(returning: ([], anchor)) }
                    return continuation.resume(throwing: error)
                }
                let ids = (deleted ?? []).map { $0.uuid.uuidString }
                let data = newAnchor.flatMap { try? NSKeyedArchiver.archivedData(withRootObject: $0, requiringSecureCoding: true) }
                continuation.resume(returning: (ids, data ?? anchor))
            }
            store.execute(query)
        }
    }
}
