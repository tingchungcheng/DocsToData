"""Pick which indexed PDFs a question is about, before retrieval.

English: Two cheap, deterministic signals narrow the search before any
vector or keyword lookup runs:

1. Name match. Documents are named `YYYY-MM-DD_Type_Subject-vN` on upload
   (backend/naming.py). When the question mentions words from a document's
   subject (e.g. "Bitrise", "2512-001", "Go Daikin proposal"), only the
   matching documents are searched. Words shared by every document carry no
   weight, so "quotation" alone never picks a document.
2. Type filter. When the question names a document type ("quotation",
   "invoice", "purchase order" / "PO", and the Chinese equivalents) only
   documents of that type are searched.

If neither signal finds anything, every candidate stays in play, so routing
can narrow a search but never empty it.
中文: 在檢索前先用兩個便宜、可預期的訊號縮小搜尋範圍：(1) 問題中提到文件名稱的
主旨字詞（例如 "Bitrise"）時只搜尋那些文件；(2) 問題提到文件類型（報價單、
發票、採購單）時只搜尋該類型。兩者都沒找到時保留全部候選，因此只會縮小、不會
變成空集合。
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

TYPES = ("quotation", "po", "invoice", "request", "sr1", "sr3", "signoff", "other")

# `2025-12-26_Quotation_Bitrise-v1`; the subject may itself contain `_`.
_DISPLAY_NAME_RE = re.compile(
    r"^(?P<date>\d{4}-\d{2}-\d{2})_(?P<type>Quotation|PO|Invoice|Request|SR1|SR3|SignOff|Other)_(?P<subject>.+?)(?:-v(?P<version>\d+))?$",
    re.I,
)

# What a question says when it means a type of document.
_QUESTION_TYPE_PATTERNS = {
    "quotation": re.compile(r"\bquot(?:e|es|ation|ations)\b|\bqtn\b|報價|报价", re.I),
    # "PO" only in capitals so "po" inside other words or casual text doesn't count.
    "po": re.compile(r"\bP\.?O\.?s?\b|\bpurchase[\s_-]*orders?\b|採購單|采购单|訂單|订单"),
    "invoice": re.compile(r"\binvoices?\b|\binv\b|發票|发票", re.I),
    "request": re.compile(r"\bproject\s+requests?\b|\brequest\s+forms?\b|需求單|需求单", re.I),
    "sr1": re.compile(r"\bSR[\s-]?1\b|\bsoftware\s+review\s*1\b|\bUI\s+design\b", re.I),
    "sr3": re.compile(r"\bSR[\s-]?3\b|\bsoftware\s+review\s*3\b|\btest\s+cases?\b|測試案例|测试用例", re.I),
    "signoff": re.compile(r"\bsign[\s-]?offs?\b|驗收|验收", re.I),
}

# Same rules as backend/naming.py::guess_type_from_name, for names that do
# not follow the display-name pattern (older uploads, manual renames).
_NAME_TYPE_PATTERNS = [
    ("signoff", re.compile(r"sign[\s_-]*off", re.I)),
    ("sr3", re.compile(r"(^|[^a-z])sr[\s_-]?3([^0-9]|$)|software[\s_-]*review[\s_-]*3", re.I)),
    ("sr1", re.compile(r"(^|[^a-z])sr[\s_-]?1([^0-9]|$)|software[\s_-]*review[\s_-]*1", re.I)),
    ("quotation", re.compile(r"quot|(^|[^a-z])(qt|qtn)([^a-z]|$)|報價|报价", re.I)),
    ("po", re.compile(r"(^|[^a-z])po([^a-z]|$)|purchase[\s_-]*order", re.I)),
    ("invoice", re.compile(r"invoice|(^|[^a-z])inv([^a-z]|$)", re.I)),
    ("request", re.compile(r"request", re.I)),
]

_TOKEN_RE = re.compile(r"[a-z0-9]+|[一-鿿]+")

# Words that never identify a particular document.
_STOPWORDS = {
    "a", "an", "and", "are", "about", "at", "be", "by", "can", "do", "does", "for", "from",
    "give", "how", "i", "in", "is", "it", "its", "me", "much", "of", "on", "or", "please",
    "show", "tell", "that", "the", "this", "to", "was", "what", "when", "where", "which",
    "who", "why", "with", "you", "your", "my", "our", "we", "there", "has", "have", "any",
    "all", "list", "summarize", "summary", "compare", "between", "vs", "versus",
    "pdf", "pdfs", "doc", "docs", "document", "documents", "file", "files", "copy",
    "final", "draft", "scan", "scanned", "signed", "new", "version", "rev",
    "respond", "reply", "answer", "traditional", "simplified", "chinese", "english",
    "only", "use", "these", "those", "using", "context",
    # Type words are handled by the type filter instead.
    "quotation", "quotations", "quote", "quotes", "qtn", "qt", "po", "pos",
    "purchase", "order", "orders", "invoice", "invoices", "inv", "other", "tax",
    "project", "projects", "request", "requests", "form", "forms", "sr1", "sr3", "software",
    "review", "reviews", "ui", "design", "test", "tests", "case", "cases", "sign", "off", "signoff",
}


def _name_tokens(text: str) -> set[str]:
    tokens: set[str] = set()
    for raw in _TOKEN_RE.findall(text.lower()):
        if "一" <= raw[0] <= "鿿":
            # Chinese has no spaces: use character pairs so "報價單內容" can match "報價".
            tokens.update(raw[i : i + 2] for i in range(max(1, len(raw) - 1)))
            continue
        if raw in _STOPWORDS:
            continue
        if raw.isdigit() and len(raw) < 3:
            continue  # page numbers, "4" in "Phase 4", "v1"
        if re.fullmatch(r"v\d+", raw):
            continue
        if len(raw) < 2:
            continue
        tokens.add(raw)
        if len(raw) > 3 and raw.endswith("s"):
            tokens.add(raw[:-1])
    return tokens


@dataclass
class DocInfo:
    source: str
    doc_type: str
    date: str | None = None
    subject: str = ""
    version: int | None = None


def parse_source(source: str) -> DocInfo:
    """Read type/date/subject out of a document name."""

    m = _DISPLAY_NAME_RE.match(source)
    if m:
        return DocInfo(
            source=source,
            doc_type=m["type"].lower(),
            date=m["date"],
            subject=m["subject"],
            version=int(m["version"]) if m["version"] else None,
        )
    doc_type = "other"
    for name, pattern in _NAME_TYPE_PATTERNS:
        if pattern.search(source):
            doc_type = name
            break
    return DocInfo(source=source, doc_type=doc_type, subject=source)


def types_in_question(question: str) -> set[str]:
    return {t for t, pattern in _QUESTION_TYPE_PATTERNS.items() if pattern.search(question)}


def _date_hints(question: str) -> set[str]:
    """`2025-12-26` / `2025/12` / `December 2025` -> `2025-12-26` / `2025-12` prefixes."""

    hints: set[str] = set()
    for m in re.finditer(r"\b((?:19|20)\d{2})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?\b", question):
        y, mo, d = m.group(1), int(m.group(2)), m.group(3)
        if 1 <= mo <= 12:
            hints.add(f"{y}-{mo:02d}" + (f"-{int(d):02d}" if d else ""))
    return hints


@dataclass
class Routing:
    """What routing decided, returned to the UI so it can explain itself."""

    sources: list[str]
    mode: str  # "selected" | "name" | "type" | "all"
    matched: list[str] = field(default_factory=list)
    doc_types: list[str] = field(default_factory=list)
    candidates: int = 0

    def to_dict(self) -> dict[str, object]:
        return {
            "mode": self.mode,
            "matched": self.matched,
            "doc_types": self.doc_types,
            "searched": self.sources,
            "candidates": self.candidates,
        }


def match_by_name(
    question: str,
    sources: list[str],
    aliases: dict[str, str] | None = None,
) -> list[str]:
    """Documents whose name shares distinctive words with the question, best first.

    `aliases` maps a source to extra text that also names it (the file name
    it was uploaded as), so a question can use either name.
    """

    if len(sources) < 2:
        return []
    aliases = aliases or {}
    q_tokens = _name_tokens(question)
    dates = _date_hints(question)
    if not q_tokens and not dates:
        return []

    names = {s: f"{parse_source(s).subject} {aliases.get(s, '')}" for s in sources}
    doc_tokens = {s: _name_tokens(text) for s, text in names.items()}
    doc_compact = {s: _compact(text) for s, text in names.items()}
    ids = _identifiers(question)
    n = len(sources)
    df: dict[str, int] = {}
    for tokens in doc_tokens.values():
        for tok in tokens:
            df[tok] = df.get(tok, 0) + 1

    # Per document: which question words it matched and how much each says.
    matched: dict[str, dict[str, float]] = {}
    for s in sources:
        hits: dict[str, float] = {}
        for tok in q_tokens & doc_tokens[s]:
            # A word in more than half the documents says little about which one is meant.
            if df[tok] * 2 <= n:
                hits[tok] = math.log(n / df[tok])
        for ident in ids:
            if ident in doc_compact[s]:
                hits[f"id:{ident}"] = math.log(n) + 1.0
        info = parse_source(s)
        if info.date and any(info.date.startswith(d) for d in dates):
            hits["date"] = math.log(n)
        if hits:
            matched[s] = hits

    if not matched:
        return []
    scores = {s: sum(h.values()) for s, h in matched.items()}
    # Each document competes only with documents that matched the same
    # words. "Bitrise and Apple Dev" keeps both quotations, while
    # "Bitrise" alone drops a document that only shares the client name.
    best_for: dict[str, float] = {}
    for s, hits in matched.items():
        for key in hits:
            best_for[key] = max(best_for.get(key, 0.0), scores[s])
    keep = [s for s, hits in matched.items() if scores[s] >= 0.6 * max(best_for[k] for k in hits)]
    return sorted(keep, key=lambda s: scores[s], reverse=True)


def _compact(text: str) -> str:
    """Lowercase with every run of separators turned into one `-`."""

    return "-" + re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "-", text.lower()).strip("-") + "-"


def _identifiers(question: str) -> list[str]:
    """Codes such as `2512/001`, `FR-W.1.3` or `INV_0042`, in compact form."""

    found = []
    for m in re.finditer(r"[A-Za-z0-9]+(?:[-_./][A-Za-z0-9]+)+", question):
        token = m.group(0)
        if not re.search(r"\d", token):
            continue  # "side-by-side" is not a code
        found.append(_compact(token))
    return found


def _latest_versions(sources: list[str], question: str) -> list[str]:
    """Of `..._Subject-v1` and `..._Subject-v2`, keep v2 unless the question asks for a version."""

    if re.search(r"\b(?:v|ver|version|rev)\.?\s*\d+\b", question, re.I):
        return sources
    latest: dict[str, tuple[int, str]] = {}
    for s in sources:
        info = parse_source(s)
        if info.version is None:
            continue
        base = s[: s.rfind("-v")]
        if base not in latest or info.version > latest[base][0]:
            latest[base] = (info.version, s)
    keep = {s for _, s in latest.values()}
    return [s for s in sources if parse_source(s).version is None or s in keep]


def route_sources(
    question: str,
    all_sources: list[str],
    selected: list[str] | None = None,
    intent: str | None = None,
    aliases: dict[str, str] | None = None,
    auto: bool = True,
) -> Routing:
    """Decide which documents to search for this question.

    `selected` is the user's explicit pick in the PDF list. When it is a
    real subset of the library it is respected as-is; when it is empty or
    everything, routing picks documents from the question. `auto=False`
    turns routing off (the user corrected a pick and chose documents).
    """

    candidates = [s for s in all_sources if not selected or s in set(selected)]
    explicit = bool(selected) and len(candidates) < len(all_sources)
    if not auto:
        return Routing(sources=candidates, mode="selected" if explicit else "all", candidates=len(candidates))
    min_docs = 2 if intent == "compare" else 1
    named = match_by_name(question, candidates, aliases)

    if explicit:
        # The user's pick stands; a question that names some of the picked
        # documents only narrows it further.
        if named and len(named) >= min_docs and len(named) < len(candidates):
            return Routing(sources=named, mode="name", matched=named, candidates=len(candidates))
        return Routing(sources=candidates, mode="selected", candidates=len(candidates))
    if len(candidates) < 2:
        return Routing(sources=candidates, mode="all", candidates=len(candidates))

    wanted_types = types_in_question(question)
    if named and wanted_types:
        typed_named = [s for s in named if parse_source(s).doc_type in wanted_types]
        named = typed_named or named
    named = _latest_versions(named, question)
    if len(named) >= min_docs:
        return Routing(
            sources=named,
            mode="name",
            matched=named,
            doc_types=sorted(wanted_types),
            candidates=len(candidates),
        )

    if wanted_types:
        typed = [s for s in candidates if parse_source(s).doc_type in wanted_types]
        if len(typed) >= min_docs:
            return Routing(
                sources=typed,
                mode="type",
                doc_types=sorted(wanted_types),
                candidates=len(candidates),
            )

    return Routing(sources=candidates, mode="all", candidates=len(candidates))
