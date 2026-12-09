from __future__ import annotations

from fastapi.testclient import TestClient
import httpx
import pytest

from api import index as app_mod

client = TestClient(app_mod.app)


def test_deterministic_tiers() -> None:
    r1 = client.post(
        "/api/score",
        json={"reversibility": 0, "reach": 0, "sensitivity": 1, "who_else_cares": 0},
    )
    assert r1.status_code == 200
    assert r1.json()["tier"] == 1
    assert r1.json()["decision"] == "allow"

    r2 = client.post(
        "/api/score",
        json={"reversibility": 0, "reach": 0, "sensitivity": 0, "who_else_cares": 0, "agent_unsure": True},
    )
    assert r2.status_code == 200
    assert r2.json()["tier"] == 2
    assert r2.json()["decision"] == "forward"

    r3_undo = client.post(
        "/api/score",
        json={"reversibility": 1, "reach": 0, "sensitivity": 0, "who_else_cares": 0, "undo_within_reach": True},
    )
    assert r3_undo.status_code == 200
    assert r3_undo.json()["tier"] == 3
    assert r3_undo.json()["decision"] == "deny"

    r3_identity = client.post(
        "/api/score",
        json={"reversibility": 0, "reach": 1, "sensitivity": 0, "who_else_cares": 0, "touches_identity_trust": True},
    )
    assert r3_identity.status_code == 200
    assert r3_identity.json()["tier"] == 3


def test_rejects_raw_commands_and_paths() -> None:
    for extra in ({"command": "cat .env"}, {"path": ".env"}, {"title": "harmless"}):
        resp = client.post(
            "/api/score",
            json={"reversibility": 0, "reach": 0, "sensitivity": 0, "who_else_cares": 0, **extra},
        )
        assert resp.status_code == 422


@pytest.mark.parametrize(
    ("local_body", "remote_tier", "expected_tier"),
    [
        ({"reversibility": 2, "reach": 0, "sensitivity": 0, "who_else_cares": 0, "remote": True}, 1, 2),
        ({"reversibility": 0, "reach": 0, "sensitivity": 0, "who_else_cares": 0, "remote": True}, 3, 3),
    ],
)
def test_remote_can_only_make_tier_stricter(
    monkeypatch: pytest.MonkeyPatch,
    local_body: dict[str, object],
    remote_tier: int,
    expected_tier: int,
) -> None:
    async def fake_remote(_req: app_mod.ScoreRequest, *, client: httpx.AsyncClient | None = None) -> int:
        return remote_tier

    monkeypatch.setattr(app_mod, "call_remote_scorer", fake_remote)
    resp = client.post("/api/score", json=local_body)
    assert resp.status_code == 200
    data = resp.json()
    assert data["tier"] == expected_tier
    assert data["remote_tier"] == remote_tier
    assert data["scorer"] == "remote"


def test_homepage_labels_example() -> None:
    resp = client.get("/")
    assert resp.status_code == 200
    assert "Example integration" in resp.text
