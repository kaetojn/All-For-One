import SwiftUI

@main
struct AllForOneApp: App {
    @StateObject private var shell = WebShell(site: AppConfig.siteURL)

    var body: some Scene {
        WindowGroup {
            ZStack {
                Color(uiColor: .afoBackground).ignoresSafeArea()
                WebView(shell: shell).ignoresSafeArea()
                if shell.offline {
                    OfflineView(retry: shell.retry)
                }
            }
            .preferredColorScheme(.dark)
        }
    }
}
