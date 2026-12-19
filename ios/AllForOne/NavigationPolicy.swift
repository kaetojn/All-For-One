import Foundation

/// Decides where a link goes: the site stays in the app, other web pages open in a Safari view,
/// mail and phone links go to the system, and anything else is dropped.
struct NavigationPolicy {
    enum Decision: Equatable {
        case allow
        case openInSafariView
        case openExternally
        case cancel
    }

    let site: Bridge.Origin

    init(site: URL) {
        guard let origin = Bridge.Origin(url: site) else { preconditionFailure("The site URL needs a scheme and host") }
        self.site = origin
    }

    func decide(url: URL, isMainFrame: Bool) -> Decision {
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "about" { return .allow }
        if Bridge.Origin(url: url) == site { return .allow }
        // An outside frame inside a page is never shown and never opens anything.
        guard isMainFrame else { return .cancel }
        switch scheme {
        case "http", "https": return .openInSafariView
        case "mailto", "tel", "sms": return .openExternally
        default: return .cancel
        }
    }
}
