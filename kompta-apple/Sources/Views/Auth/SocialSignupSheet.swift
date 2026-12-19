import SwiftUI

/// Création d'une entreprise à partir d'un compte Apple ou Google reconnu mais sans compte KOMPTA.
struct SocialSignupSheet: View {
    let pending: LoginView.PendingSocial
    let onCreate: (_ company: String, _ country: String, _ signatory: String) async throws -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var company = ""
    @State private var country = "Congo"
    @State private var signatory = ""
    @State private var accepted = false
    @State private var busy = false
    @State private var error: String?

    private let countries = ["Congo", "Cameroun", "Gabon", "Tchad", "RCA", "Guinée équatoriale"]

    private var valid: Bool {
        company.trimmingCharacters(in: .whitespaces).count >= 2 && !signatory.trimmingCharacters(in: .whitespaces).isEmpty && accepted
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Aucun compte KOMPTA n'existe encore pour ce compte \(pending.provider == "apple" ? "Apple" : "Google"). Crée ton entreprise en quelques secondes.")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                Section("Entreprise") {
                    TextField("Nom de l'entreprise", text: $company)
                    Picker("Pays", selection: $country) { ForEach(countries, id: \.self) { Text($0) } }
                }
                Section("Signataire") {
                    TextField("Ton nom complet", text: $signatory)
                }
                Section {
                    Toggle(isOn: $accepted) {
                        Text("J'accepte la politique de confidentialité, les conditions d'utilisation et la décharge de responsabilité (KOMPTA est fourni « en l'état », l'IA est indicative, je reste responsable de mes sauvegardes et obligations légales).")
                            .font(.footnote)
                    }
                    if let u = URL(string: "https://www.kompta0.com/privacy") { Link("Politique de confidentialité", destination: u).font(.footnote) }
                    if let u = URL(string: "https://www.kompta0.com/terms") { Link("Conditions d'utilisation", destination: u).font(.footnote) }
                }
                if let error { Section { Text(error).foregroundStyle(.red).font(.footnote) } }
                Section {
                    Button {
                        Task {
                            busy = true; error = nil
                            do { try await onCreate(company.trimmingCharacters(in: .whitespaces), country, signatory.trimmingCharacters(in: .whitespaces)) }
                            catch { self.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription }
                            busy = false
                        }
                    } label: {
                        HStack { Spacer(); if busy { ProgressView() } else { Text("Créer mon entreprise").bold() }; Spacer() }
                    }.disabled(!valid || busy)
                }
            }
            .navigationTitle("Créer mon entreprise")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Annuler") { dismiss() } } }
            .onAppear { if signatory.isEmpty { signatory = pending.suggestedName } }
        }
    }
}
