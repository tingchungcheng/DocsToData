"""A fixed-shape report for one indexed document, shown in the Library modal.

English: Every document gets the same sections so reports read the same way:

- `name`, `type`, `date`, `pages`, `chunks`, `original_name`, `indexed_at`
- `summary`: one lead sentence built from the key fields ("Quotation for X,
  prepared by Y for Z.") plus up to two sentences taken from the document's
  own background / purpose / proposed-solution paragraph.
- `fields`: key facts in a fixed order and grouped as parties, amounts and
  references, read from "Label: value" pairs or a label line followed by its
  value line. A field the document doesn't state is left out.

Everything is rule based (no LLM call), so it is instant, works offline and
gives the same report for the same document every time.

中文: 為文件庫的報告視窗產生固定格式的文件摘要：基本資料、一段摘要（由關鍵欄位
組成的首句加上文件背景段落的一兩句）、以及依固定順序分組的關鍵欄位（當事方、
金額、編號與日期）。全部以規則擷取，不呼叫 LLM，相同文件永遠得到相同報告。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import threading
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

from backend import naming

# (key, display label, group, label regex, value must contain a digit)
_FIELDS: list[tuple[str, str, str, str, bool]] = [
    ("project", "Project", "parties", r"project(?:\s+(?:name|title))?|subject(?:\s*/\s*project\s+name)?", False),
    ("client", "Client", "parties", r"client(?:\s*/\s*business\s+unit)?|customer|bill(?:ed)?\s+to|prepared\s+for", False),
    ("prepared_by", "Prepared by", "parties", r"prepared\s+by|vendor|supplier|issued\s+by", False),
    ("requested_by", "Requested by", "parties", r"requested\s+by|requester", False),
    ("sponsor", "Sponsor", "parties", r"(?:project\s+)?sponsor", False),
    ("attention", "Attention", "parties", r"attn|attention", False),
    ("budget", "Budget", "amounts", r"(?:estimated\s+|approved\s+)?budget", True),
    ("subtotal", "Subtotal", "amounts", r"sub-?\s*total|costs?\s+excluding\s+(?:sst|gst|vat|tax)", True),
    ("tax", "Tax", "amounts", r"(?:sst|gst|vat|tax)\s*\(?\s*\d+(?:\.\d+)?\s*%\s*\)?|tax(?:\s+amount)?", True),
    ("total", "Total", "amounts", r"(?:grand\s+)?total(?:\s+(?:amount|due|payable|cost|price))?|amount\s+due|final\s+contract\s+value|contract\s+value", True),
    ("reference", "Reference no.", "references", r"(?:ref(?:erence)?|form|quotation|quote|invoice|document|doc|po|order)\.?\s*(?:no\.?|number|#)|contract\s*/\s*po\s+reference|po\s+reference|reference", True),
    ("valid_until", "Valid until", "references", r"valid\s+until|expiry\s+date|expires(?:\s+on)?", True),
    ("go_live", "Go-live", "references", r"(?:target\s+)?go-live(?:\s+date)?", True),
    ("target", "Due date", "references", r"target\s+(?:date|completion)|due\s+date|deadline", True),
    ("priority", "Priority", "references", r"priority", False),
]
_FIELD_RES = [(key, label, group, re.compile(rf"^(?:{pattern})$", re.I), digit) for key, label, group, pattern, digit in _FIELDS]

_LABEL_VALUE = re.compile(r"^(?P<label>[A-Za-z][A-Za-z ./#&()%-]{1,40}?)\s*[:：]\s*(?P<value>.+)$")
_ZERO_WIDTH = re.compile(r"[​-‍⁠﻿]")
_PAGE_LINE = re.compile(r"^(?:page\s*)?\d{1,3}(?:\s*(?:/|of)\s*\d{1,3})?$", re.I)
_SUMMARY_HEADINGS = re.compile(
    r"^(?:\d+\.\s*)?(?:background|purpose|summary|overview|executive\s+summary|introduction|"
    r"objectives?|proposed\s+solution|project\s+(?:description|overview)|description|scope)\s*:?$",
    re.I,
)
_HEADING = re.compile(r"^(?:\d+(?:\.\d+)*\.?\s+)?[A-Z][\w /&,()'-]{0,60}$")
_SENTENCE_END = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(])")
_CURRENCY = re.compile(r"\b(MYR|RM|USD|SGD|EUR|GBP|AUD|NTD|TWD|RMB|CNY|HKD|JPY)\b|(\$)")
_MAX_VALUE = 110
_MAX_SUMMARY_SENTENCES = 2


def _clean(line: str) -> str:
    line = _ZERO_WIDTH.sub("", line).replace("\xa0", " ")
    return re.sub(r"\s+", " ", line).strip(" •·-–\t")


def _page_texts(chunks: Iterable[Any]) -> list[tuple[int, str]]:
    """One text per page, in page order, with parent/overlap duplicates removed."""

    by_page: dict[int, list[str]] = {}
    seen: set[str] = set()
    for chunk in chunks:
        text = getattr(chunk, "parent_text", None) or chunk.text
        if not text or text in seen:
            continue
        seen.add(text)
        by_page.setdefault(int(chunk.page or 0), []).append(text)
    return [(page, "\n".join(parts)) for page, parts in sorted(by_page.items())]


def _lines(pages: list[tuple[int, str]]) -> list[str]:
    """Clean lines; letterhead/footer lines repeated on several pages are dropped."""

    per_page = [[c for ln in text.splitlines() if (c := _clean(ln))] for _, text in pages]
    repeated: set[str] = set()
    if len(per_page) > 1:
        # Letterheads and footers sit on most pages; a "Total" on two pages of
        # ten is content.
        need = max(2, -(-len(per_page) * 3 // 5))
        counts = Counter(ln for lines in per_page for ln in set(lines))
        repeated = {ln for ln, n in counts.items() if n >= need and len(ln) > 12}
    out: list[str] = []
    for lines in per_page:
        for ln in lines:
            if ln in repeated or _PAGE_LINE.match(ln):
                continue
            if out and out[-1] == ln:  # chunk overlap
                continue
            out.append(ln)
    return out


def _match_field(label: str) -> tuple[str, str, str, bool] | None:
    label = label.strip(" .:：").replace("  ", " ")
    for key, display, group, regex, digit in _FIELD_RES:
        if regex.match(label):
            return key, display, group, digit
    return None


def _segments(line: str) -> list[str]:
    # "Quotation no. X · Quotation date: Y · Valid until: Z" holds three fields.
    return [s.strip() for s in re.split(r"\s+[·|]\s+", line) if s.strip()]


def _shorten(value: str) -> str:
    value = value.strip(" ,;")
    if len(value) <= _MAX_VALUE:
        return value
    return value[: _MAX_VALUE - 1].rsplit(" ", 1)[0] + "…"


def _main_currency(text: str) -> str:
    found = Counter((m.group(1) or m.group(2)).upper() for m in _CURRENCY.finditer(text))
    if not found:
        return ""
    code = found.most_common(1)[0][0]
    return "RM" if code == "RM" else code


def _with_currency(value: str, currency: str) -> str:
    if currency and re.fullmatch(r"[\d,]+(?:\.\d+)?", value):
        return f"{currency} {value}"
    return value


def extract_fields(lines: list[str], currency: str = "") -> list[dict[str, str]]:
    """Key fields in the fixed `_FIELDS` order; the first value found for each wins."""

    found: dict[str, dict[str, str]] = {}

    def offer(key: str, display: str, group: str, digit: bool, raw_label: str, value: str) -> None:
        value = _shorten(value)
        if key in found or not value or (digit and not re.search(r"\d", value)):
            return
        if _match_field(value) or value.endswith((":", "：")):  # the "value" is really another label
            return
        if key == "priority" and not re.fullmatch(r"(?i)low|medium|high|critical|urgent|p[0-4]|must|should|could", value):
            return
        if key == "tax":
            display = raw_label.strip(" :：")  # keep the rate, e.g. "SST 8%"
        if group == "amounts":
            value = _with_currency(value, currency)
        found[key] = {"key": key, "label": display, "group": group, "value": value}

    for i, line in enumerate(lines):
        for seg in _segments(line):
            m = _LABEL_VALUE.match(seg)
            if m and (hit := _match_field(m["label"])):
                offer(*hit, m["label"], m["value"])
                continue
            # "Quotation no. CLS-2026-088" has no colon.
            m2 = re.match(r"^(?P<label>(?:[A-Za-z]+\s+)?(?:no\.|number|#))\s*(?P<value>\S.*)$", seg, re.I)
            if m2 and (hit := _match_field(m2["label"])):
                offer(*hit, m2["label"], m2["value"])
                continue
            # A label on its own line, its value on the next line.
            if seg == line and (hit := _match_field(seg)) and i + 1 < len(lines):
                nxt = lines[i + 1]
                if hit[0] in {"client", "prepared_by", "attention"} and _LABEL_VALUE.match(nxt):
                    m3 = _LABEL_VALUE.match(nxt)
                    if m3 and _match_field(m3["label"]):
                        continue
                offer(*hit, seg, nxt)

    order = [key for key, *_ in _FIELDS]
    return [found[k] for k in order if k in found]


def _prose(lines: list[str]) -> list[str]:
    """Join wrapped lines into paragraphs; skip headings, labels and table cells."""

    paragraphs: list[str] = []
    current: list[str] = []
    for ln in lines:
        words = len(ln.split())
        is_prose = (
            words >= 6
            and not _LABEL_VALUE.match(ln)
            and not re.search(r"\s[·|]\s", ln)  # "No. X · Date: Y" header rows
            and re.search(r"[a-z]", ln)
        )
        # The tail of a wrapped sentence ("interface starts.") is short.
        continues = bool(current) and not current[-1].endswith((".", "!", "?", ":")) and ln[:1].islower()
        if is_prose or continues:
            current.append(ln)
            if ln.endswith((".", "!", "?")):
                paragraphs.append(" ".join(current))
                current = []
        else:
            if current:
                paragraphs.append(" ".join(current))
            current = []
    if current:
        paragraphs.append(" ".join(current))
    return paragraphs


def _sentences(paragraph: str) -> list[str]:
    # Whole sentences only: a table cell or form prompt doesn't end in a stop.
    return [
        s.strip()
        for s in _SENTENCE_END.split(paragraph)
        if len(s.split()) >= 5 and s.strip().endswith((".", "!", "?"))
    ]


def _highlight(lines: list[str]) -> list[str]:
    """Up to two sentences from the background / purpose / solution section, else the first prose."""

    for i, ln in enumerate(lines):
        if _SUMMARY_HEADINGS.match(ln):
            section: list[str] = []
            for nxt in lines[i + 1 : i + 40]:
                if section and _HEADING.match(nxt) and len(nxt.split()) <= 6 and not nxt.endswith("."):
                    break
                section.append(nxt)
            sentences = [s for p in _prose(section) for s in _sentences(p)]
            if sentences:
                return sentences[:_MAX_SUMMARY_SENTENCES]
    sentences = [s for p in _prose(lines) for s in _sentences(p)]
    return sentences[:_MAX_SUMMARY_SENTENCES]


_TYPE_PHRASE = {
    "quotation": "Quotation",
    "po": "Purchase order",
    "invoice": "Invoice",
    "request": "Project request",
    "sr1": "UI design review (SR1)",
    "sr3": "Test case review (SR3)",
    "signoff": "Project sign-off",
    "other": "Document",
}


def _lead(doc_type: str, fields: dict[str, str]) -> str:
    """'Quotation for Harbor Inventory Tracker, prepared by A for B, total MYR 129,600.00.'"""

    def first_part(value: str) -> str:
        return value.split(" - ")[0].strip()

    parts = [_TYPE_PHRASE.get(doc_type, "Document")]
    if fields.get("project"):
        parts.append(f"for {fields['project']}")
    who = []
    if fields.get("prepared_by"):
        who.append(f"prepared by {fields['prepared_by']}")
    if fields.get("client"):
        who.append(f"{'for' if who else 'from'} {first_part(fields['client'])}")
    elif fields.get("requested_by"):
        who.append(f"requested by {fields['requested_by']}")
    sentence = " ".join(parts)
    if who:
        sentence += ", " + " ".join(who)
    money = fields.get("total") or fields.get("budget")
    if money:
        sentence += f", {'total' if fields.get('total') else 'budget'} {money}"
    return sentence.rstrip(".") + "."


def _type_and_date(source: str, text: str, original_name: str) -> tuple[str, str | None]:
    m = re.match(r"^(\d{4}-\d{2}-\d{2})_([A-Za-z0-9]+)_", source)
    if m:
        label = m.group(2).lower()
        doc_type = next((k for k, v in naming.TYPE_LABELS.items() if v.lower() == label), None)
        if doc_type:
            return doc_type, m.group(1)
    doc_type = naming.detect_type(text, original_name or source)
    when = naming.detect_date(text) or naming.date_from_name(original_name or source)
    return doc_type, when.isoformat() if when else None


def build_report(source: str, chunks: list[Any]) -> dict[str, object]:
    """The Library report for `source`, built from its indexed chunks."""

    chunks = sorted(chunks, key=lambda c: (int(c.page or 0), c.chunk_id))
    pages = _page_texts(chunks)
    text = "\n".join(t for _, t in pages)
    lines = _lines(pages)
    original_name = next((c.original_name for c in chunks if getattr(c, "original_name", None)), None)

    doc_type, when = _type_and_date(source, text, original_name or "")
    fields = extract_fields(lines, _main_currency(text))
    values = {f["key"]: f["value"] for f in fields}
    highlight = _highlight([ln for ln in lines if ln not in values.values()])
    lead = _lead(doc_type, values)
    # A bare "Document." says nothing when the document's own words follow.
    summary = highlight if highlight and lead == "Document." else [lead, *highlight]

    created = sorted(c.created_at for c in chunks if getattr(c, "created_at", None))
    return {
        "source": source,
        "type": doc_type,
        "date": when,
        "pages": len({c.page for c in chunks}),
        "chunks": len(chunks),
        "words": len(text.split()),
        "original_name": original_name,
        "indexed_at": created[0] if created else None,
        "summary": " ".join(summary),
        "fields": fields,
    }


# ---------------------------------------------------------------------------
# LLM summary + key fields, cached per document
# ---------------------------------------------------------------------------
#
# English: The rules above give a fast, offline baseline. When a model is
# available, it writes the summary and fills the same fixed fields; any field
# it leaves empty falls back to the rule-based value, so the report keeps the
# same shape either way. The result is cached in `<index dir>/reports.json`
# under a signature of the document's content (not its name), so it is made
# once per document, survives a rename, and is rebuilt only on request.
# 中文: 有模型可用時，由 LLM 撰寫摘要並填入同一組固定欄位，缺少的欄位以規則擷取的
# 結果補上。結果以文件內容的雜湊值快取在索引資料夾的 reports.json，每份文件只產生
# 一次，改名後仍沿用，只有使用者要求時才重新產生。


CACHE_FILE = "reports.json"
CACHE_VERSION = 1
_MAX_LLM_CHARS = 9000
_cache_lock = threading.Lock()

_FIELD_HINTS = {
    "project": "project or product name",
    "client": "the client / customer / company the document is for",
    "prepared_by": "person and company that prepared or issued it",
    "requested_by": "person who requested it",
    "sponsor": "project sponsor",
    "attention": "attention / contact person at the client",
    "budget": "budget, with currency",
    "subtotal": "subtotal before tax, with currency",
    "tax": "tax amount with its rate, e.g. 'SST 8%: MYR 9,600.00'",
    "total": "grand total or contract value, with currency",
    "reference": "document / quotation / invoice / PO number",
    "valid_until": "validity or expiry date (YYYY-MM-DD)",
    "go_live": "go-live date (YYYY-MM-DD)",
    "target": "due date or deadline (YYYY-MM-DD)",
    "priority": "priority (Low / Medium / High)",
}

_SYSTEM = (
    "You read business documents (quotations, purchase orders, invoices, project requests, "
    "design and test reviews, sign-offs) and report on them for a busy reader. "
    "Reply with one JSON object and nothing else."
)


def signature(chunks: list[Any]) -> str:
    """Content fingerprint of a document, independent of its display name."""

    digest = hashlib.sha256()
    for chunk in sorted(chunks, key=lambda c: (int(c.page or 0), c.chunk_id)):
        part = getattr(chunk, "file_hash", None) or getattr(chunk, "content_hash", None) or chunk.text
        digest.update(str(part).encode("utf-8", "ignore"))
        digest.update(b"\0")
    return digest.hexdigest()[:32]


def _prompt(text: str, doc_type: str) -> str:
    keys = "\n".join(f'  "{k}": {hint}' for k, hint in _FIELD_HINTS.items())
    return (
        f"Document type (detected): {_TYPE_PHRASE.get(doc_type, 'Document')}\n\n"
        "Return JSON with exactly these keys:\n"
        '"summary": 2 or 3 plain sentences (max 70 words, no markdown, no bullet points) saying what '
        "this document is, who it is between, the main figure or decision, and any key date.\n"
        '"fields": an object with these keys, each a short string copied from the document '
        "(keep currency and units), or null when the document does not state it:\n"
        f"{keys}\n\n"
        "Never guess a value that is not in the document.\n\n"
        f"Document text:\n\"\"\"\n{text[:_MAX_LLM_CHARS]}\n\"\"\""
    )


def _parse_json(raw: str) -> dict[str, Any] | None:
    # Reasoning models (e.g. qwen3) may think out loud before answering.
    raw = re.sub(r"<think>.*?</think>", "", raw, flags=re.S).strip()
    raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw)
    start, end = raw.find("{"), raw.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        data = json.loads(raw[start : end + 1])
    except json.JSONDecodeError:
        return None
    return data if isinstance(data, dict) else None


def _clean_value(value: Any) -> str:
    if value is None or isinstance(value, (dict, list)):
        return ""
    value = re.sub(r"\s+", " ", str(value)).strip()
    if value.lower() in {"", "null", "none", "n/a", "na", "not stated", "unknown", "-"}:
        return ""
    return _shorten(value)


def merge_llm(base: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
    """The base report with the model's summary and fields laid over it."""

    summary = data.get("summary")
    summary = re.sub(r"\s+", " ", summary).strip() if isinstance(summary, str) else ""
    llm_fields = data.get("fields") if isinstance(data.get("fields"), dict) else {}
    rule_fields = {f["key"]: f for f in base["fields"]}

    fields = []
    for key, display, group, _pattern, _digit in _FIELDS:
        value = _clean_value(llm_fields.get(key))
        if value:
            label = rule_fields[key]["label"] if key == "tax" and key in rule_fields else display
            fields.append({"key": key, "label": label, "group": group, "value": value})
        elif key in rule_fields:
            fields.append(rule_fields[key])

    return {**base, "summary": summary or base["summary"], "fields": fields}


def _load_cache(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict) or data.get("version") != CACHE_VERSION:
        return {}
    return data.get("reports", {}) if isinstance(data.get("reports"), dict) else {}


def _save_cache(path: Path, reports: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps({"version": CACHE_VERSION, "reports": reports}, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)


def cached_report(
    index_dir: str | Path,
    source: str,
    chunks: list[Any],
    make_gateway: Any,
    *,
    refresh: bool = False,
) -> dict[str, Any]:
    """The cached report for this document, made (LLM first, rules as fallback) on a miss.

    `make_gateway()` is only called on a cache miss, so opening a report that
    was made before costs no model call.
    """

    path = Path(index_dir) / CACHE_FILE
    sig = signature(chunks)
    if not refresh:
        with _cache_lock:
            hit = _load_cache(path).get(sig)
        if hit:
            return {**hit, "source": source, "cached": True}

    base = build_report(source, chunks)
    report = {**base, "generated_by": "rules", "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    try:
        gateway = make_gateway()
        settings = getattr(gateway, "settings", None)
        model_name = getattr(settings, "ollama_chat_model", None) or getattr(settings, "openai_chat_model", None)
        pages = _page_texts(sorted(chunks, key=lambda c: (int(c.page or 0), c.chunk_id)))
        text = "\n".join(_lines(pages))
        raw = gateway.generate(_prompt(text, base["type"]), system=_SYSTEM, temperature=0.0, max_tokens=700)
        data = _parse_json(raw)
        if data:
            report = {**merge_llm(base, data), "generated_by": model_name or "llm", "generated_at": report["generated_at"]}
    except Exception as exc:  # no model / network: keep the rule-based report
        report["llm_error"] = str(exc)[:200]

    # Only a model-made report is worth keeping; a rule-based fallback is
    # retried next time in case the model is back.
    if report["generated_by"] != "rules":
        with _cache_lock:
            reports = _load_cache(path)
            reports[sig] = {k: v for k, v in report.items() if k not in {"source", "cached", "llm_error"}}
            _save_cache(path, reports)
    return {**report, "cached": False}
