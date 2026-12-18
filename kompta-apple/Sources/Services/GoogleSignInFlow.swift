import SwiftUI
import AuthenticationServices
import CryptoKit

/// « Continuer avec Google » sans SDK : OAuth 2.0 avec PKCE dans la fenêtre sécurisée du système.
/// Le client Google « iOS » est donné par le serveur (/auth/methods) ; le bouton n'apparaît que s'il existe.
enum GoogleSignInFlow {
    enum Failure: LocalizedError {
        case cancelled, failed
        var errorDescription: String? { self == .cancelled ? nil : "La connexion avec Google a échoué. Réessaie." }
    }

    private static func b64url(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    /// Rend le jeton d'identité Google, que le serveur vérifie lui-même.
    static func idToken(clientId: String, session: WebAuthenticationSession) async throws -> String {
        let scheme = "com.googleusercontent.apps." + clientId.replacingOccurrences(of: ".apps.googleusercontent.com", with: "")
        let redirect = scheme + ":/oauth2redirect"
        let verifier = b64url(Data((0..<32).map { _ in UInt8.random(in: 0...255) }))
        let challenge = b64url(Data(SHA256.hash(data: Data(verifier.utf8))))
        let state = UUID().uuidString
        var c = URLComponents(string: "https://accounts.google.com/o/oauth2/v2/auth")!
        c.queryItems = [
            .init(name: "client_id", value: clientId), .init(name: "redirect_uri", value: redirect),
            .init(name: "response_type", value: "code"), .init(name: "scope", value: "openid email profile"),
            .init(name: "code_challenge", value: challenge), .init(name: "code_challenge_method", value: "S256"),
            .init(name: "state", value: state),
        ]
        let callback: URL
        do { callback = try await session.authenticate(using: c.url!, callbackURLScheme: scheme) }
        catch let e as ASWebAuthenticationSessionError where e.code == .canceledLogin { throw Failure.cancelled }
        catch { throw Failure.failed }
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        guard items.first(where: { $0.name == "state" })?.value == state,
              let code = items.first(where: { $0.name == "code" })?.value else { throw Failure.failed }

        var req = URLRequest(url: URL(string: "https://oauth2.googleapis.com/token")!, timeoutInterval: 20)
        req.httpMethod = "POST"
        req.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var form = URLComponents()
        form.queryItems = [
            .init(name: "client_id", value: clientId), .init(name: "code", value: code), .init(name: "code_verifier", value: verifier),
            .init(name: "redirect_uri", value: redirect), .init(name: "grant_type", value: "authorization_code"),
        ]
        req.httpBody = form.percentEncodedQuery?.data(using: .utf8)
        guard let (data, resp) = try? await URLSession.shared.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let id = json["id_token"] as? String else { throw Failure.failed }
        return id
    }
}
