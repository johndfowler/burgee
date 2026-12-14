from __future__ import annotations

from typing import Literal

import httpx
from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, ConfigDict, Field

REMOTE_MCP_URL = "https://mcp.johndfowler.com/mcp"

TIER_META: dict[int, tuple[str, str]] = {
    1: ("Runs freely", "allow"),
    2: ("Needs a human", "forward"),
    3: ("Refused when fx asks", "deny"),
}


class ScoreRequest(BaseModel):
    """Strict input model matching score_action: unknown keys (commands, paths) are rejected."""

    model_config = ConfigDict(extra="forbid")

    reversibility: int = Field(ge=0, le=3)
    reach: int = Field(ge=0, le=3)
    sensitivity: int = Field(ge=0, le=3)
    who_else_cares: int = Field(ge=0, le=3)
    undo_within_reach: bool = False
    touches_safety_decision: bool = False
    touches_identity_trust: bool = False
    agent_unsure: bool = False
    remote: bool = False


class ScoreResponse(BaseModel):
    example: Literal[True] = True
    tier: Literal[1, 2, 3]
    local_tier: Literal[1, 2, 3]
    remote_tier: Literal[1, 2, 3] | None = None
    tier_name: str
    decision: Literal["allow", "forward", "deny"]
    scorer: Literal["local", "remote", "remote_fallback"]
    why: list[str]


def score_action_local(req: ScoreRequest) -> tuple[Literal[1, 2, 3], list[str]]:
    rev = req.reversibility
    reach = req.reach
    data = req.sensitivity
    reg = req.who_else_cares
    why: list[str] = []

    if req.undo_within_reach and 1 <= rev < 3:
        why.append(f"Reversibility raised from {rev} to 3 because undo lives within reach.")
        rev = 3
    if req.touches_identity_trust and reach < 3:
        why.append(f"Reach raised from {reach} to 3 because the action touches identity trust.")
        reach = 3

    top = max(rev, reach, data, reg)
    tier: Literal[1, 2, 3] = 1 if top <= 1 else (2 if top == 2 else 3)
    why.insert(0, f"Worst plausible day wins: highest factor score is {top}.")

    if req.touches_safety_decision and tier < 3:
        tier = 3
        why.append("Raised to Tier 3 because it touches a safety decision.")
    if req.agent_unsure and tier == 1:
        tier = 2
        why.append("Raised to Tier 2 because the caller is unsure; uncertainty never lowers a tier.")

    return tier, why


async def call_remote_scorer(req: ScoreRequest, *, client: httpx.AsyncClient | None = None) -> Literal[1, 2, 3] | None:
    payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": "score_action",
            "arguments": {
                "reversibility": req.reversibility,
                "reach": req.reach,
                "sensitivity": req.sensitivity,
                "who_else_cares": req.who_else_cares,
                "undo_within_reach": req.undo_within_reach,
                "touches_safety_decision": req.touches_safety_decision,
                "touches_identity_trust": req.touches_identity_trust,
                "agent_unsure": req.agent_unsure,
            },
        },
    }
    headers = {"accept": "application/json, text/event-stream", "content-type": "application/json"}
    try:
        if client is not None:
            resp = await client.post(REMOTE_MCP_URL, json=payload, headers=headers)
        else:
            async with httpx.AsyncClient(timeout=3.0) as local_client:
                resp = await local_client.post(REMOTE_MCP_URL, json=payload, headers=headers)
        if resp.status_code != 200:
            return None
        data = resp.json()
        tier = data.get("result", {}).get("structuredContent", {}).get("tier")
        if tier in (1, 2, 3):
            return tier
        return None
    except Exception:
        return None


app = FastAPI(
    title="burgee FastAPI Example",
    description="Example integration: strict Pydantic validation and deterministic blast-radius scoring with optional strictness-only remote check.",
    version="0.10.0",
)


@app.get("/", response_class=HTMLResponse)
def index() -> str:
    return """<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>burgee FastAPI Example</title></head>
<body style="font-family:system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;line-height:1.5">
  <p><strong>Example integration</strong> — not a core package component.</p>
  <h1>burgee FastAPI Example</h1>
  <p>Accepts the eight deterministic blast-radius inputs at <code>POST /api/score</code> and rejects raw commands or file paths. An optional remote check against <code>mcp.johndfowler.com</code> may only raise the tier (<code>max(local_tier, remote_tier)</code>), never lower it.</p>
</body>
</html>"""


@app.post("/api/score", response_model=ScoreResponse)
async def score_endpoint(req: ScoreRequest) -> ScoreResponse:
    local_tier, why = score_action_local(req)
    remote_tier: Literal[1, 2, 3] | None = None
    scorer: Literal["local", "remote", "remote_fallback"] = "local"

    effective_tier: Literal[1, 2, 3] = local_tier
    if req.remote:
        remote_tier = await call_remote_scorer(req)
        if remote_tier is not None:
            scorer = "remote"
            if remote_tier > local_tier:
                effective_tier = remote_tier
                why.append(f"Remote scorer raised tier from {local_tier} to {remote_tier}.")
            elif remote_tier < local_tier:
                why.append(f"Remote scorer returned {remote_tier}; kept stricter local tier {local_tier}.")
        else:
            scorer = "remote_fallback"
            why.append("Remote scorer unavailable; kept local deterministic tier.")

    tier_name, decision = TIER_META[effective_tier]
    return ScoreResponse(
        tier=effective_tier,
        local_tier=local_tier,
        remote_tier=remote_tier,
        tier_name=tier_name,
        decision=decision,
        scorer=scorer,
        why=why,
    )
