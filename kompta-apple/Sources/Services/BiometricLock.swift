import SwiftUI
import LocalAuthentication

/// Verrouillage de l'app par Face ID / Touch ID (ou code de l'appareil en secours).
/// La session reste ouverte : seul l'accès à l'écran est protégé, comme pour une app bancaire.
@MainActor
final class BiometricLock: ObservableObject {
    static let shared = BiometricLock()
    private let enabledKey = "biometric_lock_enabled"
    /// Au-delà de ce délai passé en arrière-plan, l'app se reverrouille.
    private let grace: TimeInterval = 30

    @Published private(set) var isLocked: Bool
    @Published var enabled: Bool {
        didSet { UserDefaults.standard.set(enabled, forKey: enabledKey) }
    }
    private var backgroundedAt: Date?
    private var authenticating = false

    private init() {
        let on = UserDefaults.standard.bool(forKey: enabledKey)
        enabled = on
        isLocked = on          // au lancement à froid, l'app démarre verrouillée
    }

    /// « Face ID », « Touch ID » ou « le code de l'appareil », selon ce que l'appareil sait faire.
    var methodName: String {
        let ctx = LAContext()
        _ = ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        switch ctx.biometryType {
        case .faceID: return "Face ID"
        case .touchID: return "Touch ID"
        case .opticID: return "Optic ID"
        default: return "le code de l'appareil"
        }
    }

    var isAvailable: Bool { LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) }

    private func evaluate(reason: String) async -> Bool {
        let ctx = LAContext()
        ctx.localizedCancelTitle = "Annuler"
        do { return try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) }
        catch { return false }
    }

    /// Active le verrouillage seulement si l'appareil confirme une première fois.
    func enable() async -> Bool {
        guard isAvailable, await evaluate(reason: "Activer le verrouillage de KOMPTA") else { return false }
        enabled = true
        isLocked = false
        return true
    }

    func disable() { enabled = false; isLocked = false }

    func unlock() async {
        guard enabled, isLocked, !authenticating else { return }
        authenticating = true
        defer { authenticating = false }
        if await evaluate(reason: "Déverrouiller KOMPTA") { isLocked = false }
    }

    func scenePhaseChanged(_ phase: ScenePhase) {
        guard enabled else { return }
        switch phase {
        case .background:
            backgroundedAt = Date()
        case .active:
            if let t = backgroundedAt, Date().timeIntervalSince(t) > grace { isLocked = true }
            backgroundedAt = nil
        default: break
        }
    }

    /// À la déconnexion, plus rien à protéger.
    func reset() { isLocked = false }
}

struct BiometricLockScreen: View {
    @ObservedObject var lock: BiometricLock
    @EnvironmentObject private var auth: AuthManager

    var body: some View {
        ZStack {
            (Color(hex: "#f7f8fa") ?? .white).ignoresSafeArea()
            VStack(spacing: 20) {
                KomptaLogoMark(size: 72, cornerRadius: 18)
                Text("KOMPTA est verrouillé").font(.title3.bold()).foregroundStyle(Color(hex: "#17211f") ?? .primary)
                Button { Task { await lock.unlock() } } label: {
                    Label("Déverrouiller avec \(lock.methodName)", systemImage: "faceid")
                        .font(.headline).padding(.horizontal, 22).padding(.vertical, 14)
                        .background(KomptaBrand.primary).foregroundStyle(.white)
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                Button("Se déconnecter") { lock.reset(); auth.logout() }
                    .font(.footnote).foregroundStyle(.secondary).buttonStyle(.plain)
            }
        }
        .task { await lock.unlock() }       // propose Face ID tout de suite, sans toucher à rien
    }
}
