import SwiftUI

/// Shown when the site can't load and nothing cached answered.
struct OfflineView: View {
    let retry: () -> Void

    var body: some View {
        ZStack {
            Color(uiColor: .afoBackground).ignoresSafeArea()
            VStack(spacing: 12) {
                Text("No connection")
                    .font(.title2.weight(.bold))
                    .foregroundStyle(Color(uiColor: .afoPrint))
                Text("Check your connection, then try again.")
                    .font(.body)
                    .foregroundStyle(Color(uiColor: .afoPrint2))
                    .multilineTextAlignment(.center)
                Button(action: retry) {
                    Text("Try again")
                        .font(.body.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 56)
                        .foregroundStyle(Color(uiColor: .afoBackground))
                        .background(Color(uiColor: .afoPrint), in: RoundedRectangle(cornerRadius: 12))
                }
                .padding(.top, 12)
            }
            .padding(.horizontal, 32)
        }
    }
}

#Preview { OfflineView {} }
