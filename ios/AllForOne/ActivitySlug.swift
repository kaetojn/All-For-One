import HealthKit

/// The activity name the server stores for a Health workout. The server only accepts these slugs
/// (it stamps WALK, RUN, RIDE, SWIM, HIKE, LIFT, HIIT, YOGA, DANCE, ROW, CARDIO and WORKOUT for them).
enum ActivitySlug {
    static func from(_ type: HKWorkoutActivityType) -> String {
        switch type {
        case .walking: return "walking"
        case .running: return "running"
        case .cycling, .handCycling: return "cycling"
        case .swimming: return "swimming"
        case .hiking: return "hiking"
        case .traditionalStrengthTraining, .functionalStrengthTraining: return "strength"
        case .highIntensityIntervalTraining: return "hiit"
        case .yoga: return "yoga"
        case .socialDance, .cardioDance: return "dance"
        case .rowing: return "rowing"
        case .elliptical: return "elliptical"
        default:
            // `.dance` (14) and `.danceInspiredTraining` (15) are deprecated, but older recordings still carry them.
            return type.rawValue == 14 || type.rawValue == 15 ? "dance" : "other"
        }
    }
}
