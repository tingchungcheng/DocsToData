from __future__ import annotations

from typing import Literal, TypedDict

Intent = Literal["summarize", "qa", "compare"]


class RagState(TypedDict, total=False):
    """Shared state passed between LangGraph nodes."""

    question: str
    in_dir: str
    top_k: int
    intent: Intent | None
    source_filter: list[str] | None
    # The user's own words, used to pick documents (the question itself may
    # be a long tool prompt). Falls back to `question`.
    route_text: str | None
    auto_route: bool
    routing: dict[str, object]
    answer: str
    sources: list[str]
    citations: list[dict[str, object]]
    confidence: float
