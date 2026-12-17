from app.api import routes_extra
from app.services import deepseek


def test_journal_redige_par_ia(monkeypatch):
    async def fake(messages, max_tokens=3000):
        assert "tâche A" in messages[-1]["content"]
        return "# Journal rédigé"

    monkeypatch.setattr(deepseek, "_deepseek_chat", fake)
    assert routes_extra._write_daily_note("- tâche A") == "# Journal rédigé"


def test_journal_sans_ia_garde_les_faits(monkeypatch):
    async def fake(messages, max_tokens=3000):
        return None

    monkeypatch.setattr(deepseek, "_deepseek_chat", fake)
    assert routes_extra._write_daily_note("- tâche A") is None
