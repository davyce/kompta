import SwiftUI

@main
struct KomptaApp: App {
    @StateObject private var auth  = AuthManager()
    @StateObject private var theme = CompanyTheme()
    @StateObject private var currency = CurrencyManager.shared
    @StateObject private var entitlements = EntitlementsManager.shared
    @StateObject private var lock = BiometricLock.shared
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(auth)
                .environmentObject(theme)
                .environmentObject(currency)
                .environmentObject(entitlements)
                .overlay {
                    // Face ID / Touch ID : cache tout l'écran tant que l'appareil n'a pas confirmé.
                    if auth.isAuthenticated && lock.enabled && lock.isLocked {
                        BiometricLockScreen(lock: lock).environmentObject(auth).transition(.opacity)
                    }
                }
                .onChange(of: scenePhase) { _, phase in lock.scenePhaseChanged(phase) }
                .task { await currency.refreshRate() }
                .task(id: auth.currentUser?.id) {
                    if auth.currentUser != nil { await entitlements.load() } else { entitlements.clear() }
                }
                #if os(iOS)
                .task { StoreKitManager.shared.startListeningForTransactionUpdates() }
                #endif
        }
        #if os(macOS)
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1280, height: 800)
        .commands {
            CommandGroup(replacing: .appInfo) {
                Button("À propos de KOMPTA") { }
            }
            CommandGroup(after: .windowArrangement) {
                Button("Nouvelle vente") { }
                    .keyboardShortcut("n", modifiers: [.command, .shift])
            }
        }
        #endif
    }
}
