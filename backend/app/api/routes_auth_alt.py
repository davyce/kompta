"""Connexion sans mot de passe : code par e-mail ou SMS, « Se connecter avec Apple ».

Le mot de passe reste possible (POST /auth/login). Les connexions retrouvent un utilisateur déjà invité ou
inscrit. Seule la route /auth/social/register crée un compte, et seulement avec un jeton Google ou Apple
vérifié, les consentements légaux et un nom d'entreprise (jamais un rattachement à une entreprise existante).
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.api.routes import _login_lookup_conditions
from app.core.config import get_settings
from app.core.rate_limit import limiter as _limiter
from app.core.security import create_access_token, set_auth_cookie
from app.db.session import get_db
from app.models import Employee, User
from app.models.domain import LinkedIdentity, OtpChallenge
from app.schemas.domain import TokenResponse, UserRead
from app.services.sms import SmsError, send_sms, to_international

logger = logging.getLogger("kompta.auth_alt")
router = APIRouter()

_CODE_TTL_MINUTES = 10
_MAX_ATTEMPTS = 5
_RESEND_SECONDS = 30
_MAX_PER_HOUR = 5
_BLOCKED_STATUS = {"suspended", "disabled", "archived"}


def _utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _is_prod() -> bool:
    return (get_settings().environment or "").strip().lower() in {"prod", "production", "staging"}


def _clean(identifier: str) -> tuple[str, str, str]:
    """(canal, clé de défi, valeur nettoyée). Clé : e-mail en minuscules, ou numéro sans indicatif Congo ni zéros de tête."""
    raw = (identifier or "").strip()
    if "@" in raw:
        return "email", raw.lower(), raw
    digits = "".join(c for c in raw if c.isdigit())
    if len(digits) < 8:
        raise HTTPException(400, "Numéro ou e-mail invalide.")
    if digits.startswith("00"):
        digits = digits[2:]
    if digits.startswith("242") and len(digits) > 9:
        digits = digits[3:]
    return "phone", digits.lstrip("0"), raw


def _hash(code: str) -> str:
    return hmac.new(get_settings().secret_key.encode(), code.encode(), hashlib.sha256).hexdigest()


def _mask(channel: str, raw: str) -> str:
    if channel == "email":
        name, _, dom = raw.partition("@")
        return f"{name[:2]}***@{dom}"
    d = "".join(c for c in raw if c.isdigit())
    return f"{d[:3]}…{d[-2:]}"


def _find_user(db: Session, identifier: str) -> User | None:
    """Plusieurs lignes User peuvent partager un e-mail (une par entreprise) : on prend la plus récemment utilisée."""
    rows = db.scalars(select(User).where(_login_lookup_conditions(identifier))).all()
    rows = [u for u in rows if u.is_active and u.account_status not in _BLOCKED_STATUS]
    if not rows:
        return None
    return max(rows, key=lambda u: (u.last_login_at or datetime.min, u.id))


def _open_session(user: User, request: Request, response: Response, db: Session) -> TokenResponse:
    if user.account_status in _BLOCKED_STATUS or not user.is_active:
        raise HTTPException(403, "Compte suspendu ou désactivé.")
    user.last_login_at = _utcnow()
    fwd = request.headers.get("x-forwarded-for", "")
    ip = (fwd.split(",")[0].strip() if fwd else "") or (request.client.host if request.client else "")
    if ip:
        user.last_login_ip = ip[:64]
    if user.employee_id:
        emp = db.get(Employee, user.employee_id)
        if emp:
            emp.last_login_at = user.last_login_at
    db.commit()
    db.refresh(user)
    token = create_access_token(str(user.id), {"role": user.role, "company_id": user.company_id, "ver": user.token_version})
    set_auth_cookie(response, token)
    return TokenResponse(access_token=token, user=UserRead.model_validate(user), must_change_password=user.must_change_password)


# ── Modes disponibles ───────────────────────────────────────────────────────
@router.get("/auth/methods")
def auth_methods() -> dict:
    s = get_settings()
    return {
        "password": True,
        "email_code": s.email_enabled,
        "sms_code": s.sms_enabled or not _is_prod(),
        "google": bool(s.google_client_id),
        "google_ios_client_id": s.google_ios_client_id or None,
        "apple": True,
    }


# ── Code par e-mail ou SMS ──────────────────────────────────────────────────
class CodeRequest(BaseModel):
    identifier: str


class CodeVerify(BaseModel):
    identifier: str
    code: str
    totp_code: str | None = None


@router.post("/auth/code/request")
@_limiter.limit("10/minute")
def request_code(payload: CodeRequest, request: Request, background: BackgroundTasks, db: Session = Depends(get_db)) -> dict:
    s = get_settings()
    channel, key, raw = _clean(payload.identifier)
    if channel == "email" and not s.email_enabled and _is_prod():
        raise HTTPException(503, "Les codes par e-mail ne sont pas encore activés. Utilise ton mot de passe.")
    if channel == "phone" and not (s.sms_enabled or not _is_prod()):
        raise HTTPException(503, "Les codes par SMS ne sont pas encore activés. Utilise ton mot de passe.")
    out = {"sent": True, "channel": channel, "masked": _mask(channel, raw), "expires_in": _CODE_TTL_MINUTES * 60}

    now = _utcnow()
    recent = db.scalars(
        select(OtpChallenge).where(OtpChallenge.key == key, OtpChallenge.created_at > now - timedelta(hours=1))
    ).all()
    if len(recent) >= _MAX_PER_HOUR or any((now - c.created_at).total_seconds() < _RESEND_SECONDS for c in recent):
        return out    # même réponse : on n'envoie rien de plus, sans rien révéler

    user = _find_user(db, raw)
    if user is None:
        return out    # anti-énumération : aucune différence visible
    for c in db.scalars(select(OtpChallenge).where(OtpChallenge.key == key, OtpChallenge.used_at.is_(None))).all():
        c.used_at = now
    code = f"{secrets.randbelow(1_000_000):06d}"
    db.add(OtpChallenge(channel=channel, key=key, code_hash=_hash(code), expires_at=now + timedelta(minutes=_CODE_TTL_MINUTES),
                        request_ip=(request.client.host if request.client else "")[:64]))
    db.commit()

    if channel == "email":
        from app.services.email import send_email
        html = (f"<p>Bonjour {user.full_name},</p><p>Ton code de connexion KOMPTA : <b style='font-size:22px;letter-spacing:4px'>{code}</b></p>"
                f"<p>Il expire dans {_CODE_TTL_MINUTES} minutes. Si tu n'as rien demandé, ignore ce message.</p>")
        background.add_task(send_email, raw, f"Ton code KOMPTA : {code}", html)
    else:
        phone = to_international(user.phone or raw)

        def _send() -> None:
            try:
                send_sms(phone, f"KOMPTA : ton code de connexion est {code}. Il expire dans {_CODE_TTL_MINUTES} min. Ne le partage à personne.")
            except SmsError as exc:
                logger.error("Code SMS non envoyé : %s", exc)
        background.add_task(_send)
    if not _is_prod() and (channel == "phone" or not s.email_enabled):
        out["dev_code"] = code     # jamais en production
    return out


@router.post("/auth/code/verify", response_model=TokenResponse)
@_limiter.limit("20/minute")
def verify_code(payload: CodeVerify, request: Request, response: Response, db: Session = Depends(get_db)) -> TokenResponse:
    channel, key, raw = _clean(payload.identifier)
    now = _utcnow()
    bad = HTTPException(401, "Code incorrect ou expiré.")
    ch = db.scalar(select(OtpChallenge).where(OtpChallenge.key == key, OtpChallenge.used_at.is_(None)).order_by(OtpChallenge.id.desc()))
    if ch is None or ch.expires_at < now or ch.attempts >= _MAX_ATTEMPTS:
        raise bad
    ch.attempts += 1
    if not hmac.compare_digest(ch.code_hash, _hash((payload.code or "").strip())):
        db.commit()
        raise bad
    user = _find_user(db, raw)
    if user is None:
        raise bad
    if user.totp_enabled and user.totp_secret:     # le code reçu ne remplace pas la double authentification
        import pyotp
        if not payload.totp_code:
            db.commit()
            raise HTTPException(401, "2fa_required")
        if not pyotp.TOTP(user.totp_secret).verify(payload.totp_code.strip(), valid_window=1):
            db.commit()
            raise HTTPException(401, "Code 2FA invalide")
    ch.used_at = now
    return _open_session(user, request, response, db)


# ── Se connecter avec Apple ─────────────────────────────────────────────────
class AppleLogin(BaseModel):
    identity_token: str


_APPLE_JWKS = None


def verify_apple_token(token: str) -> dict:
    """Vérifie signature, émetteur, expiration et audience d'un jeton Apple (clés publiques d'Apple)."""
    global _APPLE_JWKS
    import jwt
    if _APPLE_JWKS is None:
        _APPLE_JWKS = jwt.PyJWKClient("https://appleid.apple.com/auth/keys", cache_keys=True)
    key = _APPLE_JWKS.get_signing_key_from_jwt(token).key
    audiences = [a.strip() for a in get_settings().apple_bundle_ids.split(",") if a.strip()]
    return jwt.decode(token, key, algorithms=["RS256"], audience=audiences, issuer="https://appleid.apple.com")


def _apple_claims(token: str) -> dict:
    try:
        info = verify_apple_token(token)
    except Exception:
        raise HTTPException(401, "Jeton Apple invalide ou expiré.")
    if not info.get("sub"):
        raise HTTPException(401, "Jeton Apple invalide ou expiré.")
    return info


@router.post("/auth/apple", response_model=TokenResponse)
@_limiter.limit("20/minute")
def apple_login(payload: AppleLogin, request: Request, response: Response, db: Session = Depends(get_db)) -> TokenResponse:
    info = _apple_claims(payload.identity_token)
    sub = str(info["sub"])
    link = db.scalar(select(LinkedIdentity).where(LinkedIdentity.provider == "apple", LinkedIdentity.subject == sub))
    user = db.get(User, link.user_id) if link else None
    if user is None:
        email = (info.get("email") or "").strip().lower()
        verified = info.get("email_verified") in (True, "true")
        if email and verified and not email.endswith("@privaterelay.appleid.com"):
            user = _find_user(db, email)
        if user is None:
            raise HTTPException(404, "Aucun compte KOMPTA n'est associé à cet identifiant Apple. Connecte-toi avec ton mot de passe "
                                     "puis associe Apple dans Réglages > Sécurité, ou demande une invitation à ton administrateur.")
        db.add(LinkedIdentity(user_id=user.id, provider="apple", subject=sub))
    return _open_session(user, request, response, db)


@router.post("/auth/apple/link")
def apple_link(payload: AppleLogin, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)) -> dict:
    """Associe l'identifiant Apple au compte connecté (utile si Apple masque l'e-mail)."""
    sub = str(_apple_claims(payload.identity_token)["sub"])
    other = db.scalar(select(LinkedIdentity).where(LinkedIdentity.provider == "apple", LinkedIdentity.subject == sub))
    if other and other.user_id != current_user.id:
        raise HTTPException(409, "Cet identifiant Apple est déjà associé à un autre compte.")
    if other is None:
        db.add(LinkedIdentity(user_id=current_user.id, provider="apple", subject=sub))
        db.commit()
    return {"linked": True}


# ── Créer son entreprise avec Google ou Apple ───────────────────────────────
class SocialRegister(BaseModel):
    provider: str                     # "google" | "apple"
    credential: str                   # jeton d'identité vérifié côté serveur
    company_name: str
    country: str = "Congo"
    industry: str = "Services"
    admin_full_name: str = ""
    signatory_name: str = ""
    accept_privacy: bool = False
    accept_terms: bool = False
    accept_disclaimer: bool = False


def _google_claims(token: str) -> dict:
    s = get_settings()
    try:
        from google.auth.transport import requests as google_requests
        from google.oauth2 import id_token as google_id_token
        info = google_id_token.verify_oauth2_token(token, google_requests.Request(), None)
    except Exception:
        raise HTTPException(401, "Jeton Google invalide ou expiré.")
    if info.get("aud") not in {x for x in (s.google_client_id, s.google_ios_client_id) if x}:
        raise HTTPException(401, "Jeton Google invalide ou expiré.")
    if not info.get("email_verified"):
        raise HTTPException(401, "E-mail Google non vérifié.")
    return info


@router.post("/auth/social/register", response_model=TokenResponse, status_code=201)
@_limiter.limit("10/minute")
def social_register(payload: SocialRegister, request: Request, response: Response, db: Session = Depends(get_db)) -> TokenResponse:
    from app.api.routes import register_company
    from app.schemas.domain import CompanyRegistrationRequest

    if payload.provider == "google":
        info = _google_claims(payload.credential)
    elif payload.provider == "apple":
        info = _apple_claims(payload.credential)
    else:
        raise HTTPException(400, "Fournisseur inconnu.")
    email = (info.get("email") or "").strip().lower()
    if not email:
        raise HTTPException(400, "Ce compte ne communique pas d'adresse e-mail. Crée ton compte avec un e-mail et un mot de passe.")
    if payload.provider == "apple" and info.get("email_verified") not in (True, "true"):
        raise HTTPException(401, "E-mail Apple non vérifié.")
    if _find_user(db, email) is not None:
        raise HTTPException(409, "Un compte existe déjà avec cet e-mail. Utilise « Se connecter ».")
    name = (payload.admin_full_name or info.get("name") or email.split("@")[0]).strip()
    if len(name) < 2:
        name = email.split("@")[0] or "Administrateur"
    req = CompanyRegistrationRequest(
        company_name=payload.company_name, industry=payload.industry, country=payload.country,
        admin_full_name=name, admin_email=email,
        password=secrets.token_urlsafe(24),        # inutilisé : la connexion passe par Google/Apple (ou « mot de passe oublié »)
        signatory_name=payload.signatory_name or name,
        accept_privacy=payload.accept_privacy, accept_terms=payload.accept_terms, accept_disclaimer=payload.accept_disclaimer,
    )
    out = register_company(req, response, db)
    if payload.provider == "apple":
        db.add(LinkedIdentity(user_id=out.user.id, provider="apple", subject=str(info["sub"])))
        db.commit()
    return out
