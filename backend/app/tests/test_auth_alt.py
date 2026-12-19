"""Connexion par code (e-mail, SMS) et Apple : jamais de compte créé, jamais de code en clair."""
from fastapi.testclient import TestClient

from app.main import app

ADMIN = "admin@kompta.local"


def _request(client, identifier):
    return client.post("/api/auth/code/request", json={"identifier": identifier})


def test_methods_publiques() -> None:
    with TestClient(app) as client:
        body = client.get("/api/auth/methods").json()
        assert body["password"] is True and body["apple"] is True


def test_code_email_connecte_un_compte_existant() -> None:
    with TestClient(app) as client:
        r = _request(client, ADMIN)
        assert r.status_code == 200 and r.json()["channel"] == "email"
        code = r.json()["dev_code"]
        bad = client.post("/api/auth/code/verify", json={"identifier": ADMIN, "code": "000000" if code != "000000" else "111111"})
        assert bad.status_code == 401
        ok = client.post("/api/auth/code/verify", json={"identifier": ADMIN, "code": code})
        assert ok.status_code == 200, ok.text
        token = ok.json()["access_token"]
        me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
        assert me.json()["email"] == ADMIN
        again = client.post("/api/auth/code/verify", json={"identifier": ADMIN, "code": code})
        assert again.status_code == 401


def test_compte_inconnu_ne_revele_rien_et_ne_cree_rien() -> None:
    with TestClient(app) as client:
        r = _request(client, "personne-inconnue@exemple.com")
        assert r.status_code == 200 and "dev_code" not in r.json()
        v = client.post("/api/auth/code/verify", json={"identifier": "personne-inconnue@exemple.com", "code": "123456"})
        assert v.status_code == 401


def test_cinq_mauvais_essais_bloquent_le_code() -> None:
    with TestClient(app) as client:
        ident = "superadmin@kompta.io"
        code = _request(client, ident).json()["dev_code"]
        for _ in range(5):
            client.post("/api/auth/code/verify", json={"identifier": ident, "code": "999999" if code != "999999" else "888888"})
        assert client.post("/api/auth/code/verify", json={"identifier": ident, "code": code}).status_code == 401


def test_code_sms_par_numero() -> None:
    with TestClient(app) as client:
        r = _request(client, "+242060000099")
        assert r.status_code == 200 and r.json()["channel"] == "phone"
        ok = client.post("/api/auth/code/verify", json={"identifier": "06 000 0099", "code": r.json()["dev_code"]})
        assert ok.status_code == 200, ok.text


def test_apple_jeton_invalide_refuse() -> None:
    with TestClient(app) as client:
        assert client.post("/api/auth/apple", json={"identity_token": "faux"}).status_code == 401


def test_apple_connecte_par_identifiant_lie(monkeypatch) -> None:
    from app.api import routes_auth_alt as m

    monkeypatch.setattr(m, "verify_apple_token", lambda t: {"sub": "apple-sub-1", "email": "x@privaterelay.appleid.com", "email_verified": "true"})
    with TestClient(app) as client:
        assert client.post("/api/auth/apple", json={"identity_token": "t"}).status_code == 404
        login = client.post("/api/auth/login", json={"email": ADMIN, "password": "kompta123"}).json()
        h = {"Authorization": f"Bearer {login['access_token']}"}
        assert client.post("/api/auth/apple/link", json={"identity_token": "t"}, headers=h).json() == {"linked": True}
        ok = client.post("/api/auth/apple", json={"identity_token": "t"})
        assert ok.status_code == 200 and ok.json()["user"]["email"] == ADMIN


def test_inscription_google_cree_entreprise_et_refuse_doublon(monkeypatch) -> None:
    from app.api import routes_auth_alt as alt
    monkeypatch.setattr(alt, "_google_claims", lambda t: {"email": "nouveau.social@exemple.com", "name": "Nouvelle Personne", "email_verified": True})
    body = {"provider": "google", "credential": "x", "company_name": "Social SARL", "country": "Congo",
            "accept_privacy": True, "accept_terms": True, "accept_disclaimer": True}
    with TestClient(app) as client:
        refused = client.post("/api/auth/social/register", json={**body, "accept_terms": False})
        assert refused.status_code == 400
        ok = client.post("/api/auth/social/register", json=body)
        assert ok.status_code == 201, ok.text
        me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {ok.json()['access_token']}"}).json()
        assert me["email"] == "nouveau.social@exemple.com" and me["role"] == "admin_entreprise"
        assert client.post("/api/auth/social/register", json=body).status_code == 409
