"""Envoi de SMS (codes de connexion).

- `console` : développement, le message est écrit dans les journaux (jamais en production).
- `http` : un agrégateur SMS joint par une API JSON, en-tête « Authorization: Bearer <clé> ».
  - `generic` : corps {"to", "from", "message"}.
  - `esms` : eSMS Africa, corps {"to", "text", "sender_id"} ; accepté seulement si status « submitted ».
Réglages : SMS_BACKEND, SMS_PROVIDER, SMS_API_URL, SMS_API_KEY, SMS_SENDER.
"""
from __future__ import annotations

import logging

import httpx

from app.core.config import get_settings

logger = logging.getLogger("kompta.sms")


class SmsError(Exception):
    """L'envoi a échoué. Le message ne contient jamais le code ni le numéro complet."""


def _mask(phone: str) -> str:
    return phone[:4] + "…" + phone[-2:] if len(phone) > 6 else "…"


def to_international(raw: str) -> str:
    """Numéro au format international sans « + » (Congo-Brazzaville par défaut pour un numéro local)."""
    digits = "".join(c for c in raw if c.isdigit())
    if raw.strip().startswith("+") or digits.startswith("00"):
        return digits[2:] if digits.startswith("00") else digits
    if digits.startswith("0"):
        return "242" + digits[1:]
    if len(digits) <= 9:
        return "242" + digits
    return digits


def send_sms(phone: str, message: str) -> None:
    s = get_settings()
    if s.sms_backend == "console":
        logger.warning("SMS (console) vers %s : %s", _mask(phone), message)
        return
    if s.sms_backend != "http":
        raise SmsError(f"SMS_BACKEND '{s.sms_backend}' est inconnu.")
    body = (
        {"to": phone, "text": message, "sender_id": s.sms_sender}
        if s.sms_provider == "esms"
        else {"to": phone, "from": s.sms_sender, "message": message}
    )
    try:
        r = httpx.post(s.sms_api_url, json=body, headers={"Authorization": f"Bearer {s.sms_api_key}"}, timeout=8)
    except httpx.HTTPError as exc:
        raise SmsError(f"fournisseur injoignable ({type(exc).__name__})") from None
    if not 200 <= r.status_code < 300:
        logger.error("SMS non envoyé à %s : le fournisseur a répondu %s", _mask(phone), r.status_code)
        raise SmsError(f"le fournisseur a répondu {r.status_code}")
    if s.sms_provider == "esms":
        try:
            status = r.json().get("status")
        except ValueError:
            status = None
        if status not in ("submitted", "scheduled"):
            raise SmsError(f"le fournisseur n'a pas accepté le message (statut : {status or 'inconnu'})")
