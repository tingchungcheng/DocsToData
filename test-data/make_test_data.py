"""Generate fake project PDFs for testing DocsToData.

Everything here is invented: the company (Lumenfield Systems), its clients,
vendors, people, prices and dates. Use these files instead of real company
documents when trying the Projects board and the #summarize, #compare and
#plan tools.

Run from the repository root:

    python test-data/make_test_data.py

Needs `reportlab` (pip install reportlab). The PDFs are written to
test-data/pdfs/.
"""

from __future__ import annotations

from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import (
    KeepTogether,
    ListFlowable,
    ListItem,
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

OUT = Path(__file__).resolve().parent / "pdfs"

COMPANY = "Lumenfield Systems Sdn Bhd"
COMPANY_ADDR = "Level 9, Menara Cendana, 12 Jalan Kiara Hijau, 50480 Kuala Lumpur"
FOOTER = "TEST DATA - fictional company and figures, generated for DocsToData testing"

styles = getSampleStyleSheet()
H1 = ParagraphStyle("H1", parent=styles["Title"], fontSize=18, leading=22, spaceAfter=4, alignment=0)
H2 = ParagraphStyle("H2", parent=styles["Heading2"], fontSize=12.5, leading=16, spaceBefore=10, spaceAfter=4)
BODY = ParagraphStyle("Body", parent=styles["BodyText"], fontSize=9.5, leading=13)
SMALL = ParagraphStyle("Small", parent=BODY, fontSize=8, leading=10, textColor=colors.HexColor("#555555"))
RIGHT = ParagraphStyle("Right", parent=BODY, alignment=TA_RIGHT)
ACCENT = colors.HexColor("#1c4f7a")
GRID = colors.HexColor("#b8c2cc")
HEAD_BG = colors.HexColor("#e6edf4")


def p(text: str, style: ParagraphStyle = BODY) -> Paragraph:
    return Paragraph(text, style)


def bullets(items: list[str]) -> ListFlowable:
    return ListFlowable([ListItem(p(i), leftIndent=10) for i in items], bulletType="bullet", start="•", leftIndent=12)


def table(rows: list[list], widths: list[float], header: bool = True, align_right_cols: tuple[int, ...] = ()) -> Table:
    data = [[c if isinstance(c, Paragraph) else p(str(c)) for c in row] for row in rows]
    t = Table(data, colWidths=[w * mm for w in widths], repeatRows=1 if header else 0)
    style = [
        ("GRID", (0, 0), (-1, -1), 0.5, GRID),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]
    if header:
        style.append(("BACKGROUND", (0, 0), (-1, 0), HEAD_BG))
    for col in align_right_cols:
        style.append(("ALIGN", (col, 1), (col, -1), "RIGHT"))
    t.setStyle(TableStyle(style))
    return t


def kv(rows: list[tuple[str, str]], widths=(45, 125)) -> Table:
    t = Table([[p(f"<b>{k}</b>"), p(v)] for k, v in rows], colWidths=[w * mm for w in widths])
    t.setStyle(
        TableStyle(
            [
                ("GRID", (0, 0), (-1, -1), 0.5, GRID),
                ("BACKGROUND", (0, 0), (0, -1), HEAD_BG),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]
        )
    )
    return t


def signatures(people: list[tuple[str, str, str]]) -> KeepTogether:
    """(role, name, date) per signer."""

    rows = [["Role", "Name", "Signature", "Date"]]
    for role, name, when in people:
        rows.append([role, name, "", when])
    t = table(rows, [42, 48, 45, 35])
    t.setStyle(TableStyle([("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white]), ("TOPPADDING", (0, 1), (-1, -1), 12)]))
    return KeepTogether([p("Approvals", H2), t])


def build(filename: str, issuer: str, issuer_addr: str, story: list) -> None:
    def on_page(canvas, doc):
        canvas.saveState()
        canvas.setStrokeColor(ACCENT)
        canvas.setLineWidth(2)
        canvas.line(18 * mm, A4[1] - 14 * mm, A4[0] - 18 * mm, A4[1] - 14 * mm)
        canvas.setFont("Helvetica-Bold", 9)
        canvas.setFillColor(ACCENT)
        canvas.drawString(18 * mm, A4[1] - 11 * mm, issuer)
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(colors.HexColor("#555555"))
        canvas.drawRightString(A4[0] - 18 * mm, A4[1] - 11 * mm, issuer_addr)
        canvas.drawString(18 * mm, 10 * mm, FOOTER)
        canvas.drawRightString(A4[0] - 18 * mm, 10 * mm, f"Page {doc.page}")
        canvas.restoreState()

    doc = SimpleDocTemplate(
        str(OUT / filename),
        pagesize=A4,
        leftMargin=18 * mm,
        rightMargin=18 * mm,
        topMargin=20 * mm,
        bottomMargin=18 * mm,
        title=filename.removesuffix(".pdf"),
        author=issuer,
    )
    doc.build(story, onFirstPage=on_page, onLaterPages=on_page)
    print("wrote", OUT / filename)


# ---------------------------------------------------------------------------
# Project request forms
# ---------------------------------------------------------------------------


def request_form(filename: str, d: dict) -> None:
    story = [
        p("PROJECT REQUEST FORM", H1),
        p(f"Form no. {d['no']} &nbsp;·&nbsp; Request date: {d['date']}", SMALL),
        Spacer(1, 6),
        kv(
            [
                ("Project name", d["project"]),
                ("Client / business unit", d["client"]),
                ("Requested by", d["requester"]),
                ("Project sponsor", d["sponsor"]),
                ("Lumenfield account lead", d["lead"]),
                ("Priority", d["priority"]),
                ("Target go-live", d["golive"]),
                ("Estimated budget", d["budget"]),
            ]
        ),
        p("1. Background", H2),
        p(d["background"]),
        p("2. Objectives", H2),
        bullets(d["objectives"]),
        p("3. Scope", H2),
        p("<b>In scope</b>"),
        bullets(d["in_scope"]),
        p("<b>Out of scope</b>"),
        bullets(d["out_scope"]),
        p("4. Functional requirements", H2),
        table([["ID", "Requirement", "Priority"], *d["requirements"]], [16, 128, 26]),
        p("5. Non-functional requirements", H2),
        bullets(d["nfr"]),
        p("6. Users and volumes", H2),
        p(d["users"]),
        p("7. Integrations and data", H2),
        bullets(d["integrations"]),
        p("8. Assumptions, constraints and risks", H2),
        bullets(d["risks"]),
        p("9. Key milestones requested", H2),
        table([["Milestone", "Target date"], *d["milestones"]], [120, 50]),
        Spacer(1, 6),
        signatures(d["approvals"]),
    ]
    build(filename, COMPANY, COMPANY_ADDR, story)


# ---------------------------------------------------------------------------
# Software review 1: UI design
# ---------------------------------------------------------------------------


def sr1_doc(filename: str, d: dict) -> None:
    story = [
        p("SOFTWARE REVIEW 1 (SR1) - UI DESIGN", H1),
        p(f"Document no. {d['no']} &nbsp;·&nbsp; Version {d['version']} &nbsp;·&nbsp; Review date: {d['date']}", SMALL),
        Spacer(1, 6),
        kv(
            [
                ("Project", d["project"]),
                ("Client", d["client"]),
                ("Related request", d["request_ref"]),
                ("UI/UX lead", d["designer"]),
                ("Reviewers", d["reviewers"]),
                ("Design tool / prototype", d["prototype"]),
                ("Review outcome", d["outcome"]),
            ]
        ),
        p("1. Purpose", H2),
        p(
            "This document records the first software review (SR1) for the project. It presents the "
            "information architecture, key screens and interaction decisions, and lists the feedback that "
            "must be closed before development of the user interface starts."
        ),
        p("2. Design principles", H2),
        bullets(d["principles"]),
        p("3. Screen inventory", H2),
        table([["#", "Screen", "Purpose", "Status"], *d["screens"]], [10, 45, 90, 25]),
        p("4. Navigation and layout", H2),
        p(d["navigation"]),
        p("5. Visual style", H2),
        kv(d["style"], widths=(45, 125)),
        p("6. Accessibility", H2),
        bullets(d["a11y"]),
        p("7. Review feedback and actions", H2),
        table([["ID", "Feedback", "Owner", "Due", "Status"], *d["feedback"]], [14, 82, 28, 24, 22]),
        p("8. Decision", H2),
        p(d["decision"]),
        Spacer(1, 6),
        signatures(d["approvals"]),
    ]
    build(filename, COMPANY, COMPANY_ADDR, story)


# ---------------------------------------------------------------------------
# Software review 3: test cases
# ---------------------------------------------------------------------------


def sr3_doc(filename: str, d: dict) -> None:
    cases = d["cases"]
    passed = sum(1 for c in cases if c[5] == "Pass")
    failed = sum(1 for c in cases if c[5] == "Fail")
    blocked = sum(1 for c in cases if c[5] == "Blocked")
    story = [
        p("SOFTWARE REVIEW 3 (SR3) - TEST CASES", H1),
        p(f"Document no. {d['no']} &nbsp;·&nbsp; Version {d['version']} &nbsp;·&nbsp; Review date: {d['date']}", SMALL),
        Spacer(1, 6),
        kv(
            [
                ("Project", d["project"]),
                ("Client", d["client"]),
                ("Build under test", d["build"]),
                ("Test environment", d["env"]),
                ("QA lead", d["qa"]),
                ("Test period", d["period"]),
            ]
        ),
        p("1. Summary", H2),
        table(
            [
                ["Total cases", "Passed", "Failed", "Blocked", "Pass rate"],
                [str(len(cases)), str(passed), str(failed), str(blocked), f"{passed / len(cases):.0%}"],
            ],
            [34, 34, 34, 34, 34],
        ),
        Spacer(1, 4),
        p(d["summary"]),
        p("2. Test cases", H2),
        table([["ID", "Area", "Scenario", "Expected result", "Priority", "Result"], *cases], [15, 20, 48, 51, 19, 16]),
        p("3. Open defects", H2),
        table([["Defect", "Description", "Severity", "Owner", "Target fix"], *d["defects"]], [18, 80, 20, 28, 24]),
        p("4. Exit criteria", H2),
        bullets(d["exit"]),
        p("5. Recommendation", H2),
        p(d["recommendation"]),
        Spacer(1, 6),
        signatures(d["approvals"]),
    ]
    build(filename, COMPANY, COMPANY_ADDR, story)


# ---------------------------------------------------------------------------
# Sign-off
# ---------------------------------------------------------------------------


def signoff_doc(filename: str, d: dict) -> None:
    story = [
        p("PROJECT SIGN-OFF AND ACCEPTANCE", H1),
        p(f"Document no. {d['no']} &nbsp;·&nbsp; Sign-off date: {d['date']}", SMALL),
        Spacer(1, 6),
        kv(
            [
                ("Project", d["project"]),
                ("Client", d["client"]),
                ("Contract / PO reference", d["po"]),
                ("Go-live date", d["golive"]),
                ("Final contract value", d["value"]),
            ]
        ),
        p("1. Deliverables accepted", H2),
        table([["Deliverable", "Accepted on", "Notes"], *d["deliverables"]], [70, 30, 70]),
        p("2. Review history", H2),
        table([["Review", "Date", "Outcome"], *d["reviews"]], [60, 30, 80]),
        p("3. Outstanding items carried into support", H2),
        bullets(d["outstanding"]),
        p("4. Warranty and support", H2),
        p(d["warranty"]),
        p("5. Acceptance statement", H2),
        p(
            f"By signing below, {d['client']} confirms that the deliverables listed above have been received, "
            "tested and accepted, and that the project is closed subject to the outstanding items in section 3. "
            "Final invoicing may proceed in line with the payment schedule."
        ),
        Spacer(1, 6),
        signatures(d["approvals"]),
    ]
    build(filename, COMPANY, COMPANY_ADDR, story)


# ---------------------------------------------------------------------------
# Vendor quotations
# ---------------------------------------------------------------------------


def quotation(filename: str, d: dict) -> None:
    subtotal = sum(q * u for _, q, u in d["items"])
    tax = round(subtotal * d["tax_rate"], 2)
    total = subtotal + tax
    rows = [["#", "Description", "Qty", "Unit price (MYR)", "Amount (MYR)"]]
    for i, (desc, qty, unit) in enumerate(d["items"], start=1):
        rows.append([str(i), desc, str(qty), f"{unit:,.2f}", f"{qty * unit:,.2f}"])
    rows += [
        ["", "", "", p("<b>Subtotal</b>", RIGHT), f"{subtotal:,.2f}"],
        ["", "", "", p(f"<b>SST {d['tax_rate']:.0%}</b>", RIGHT), f"{tax:,.2f}"],
        ["", "", "", p("<b>Total</b>", RIGHT), p(f"<b>{total:,.2f}</b>", RIGHT)],
    ]
    story = [
        p("QUOTATION", H1),
        p(f"Quotation no. {d['no']} &nbsp;·&nbsp; Quotation date: {d['date']} &nbsp;·&nbsp; Valid until: {d['valid']}", SMALL),
        Spacer(1, 6),
        kv(
            [
                ("Prepared for", f"{COMPANY}<br/>{COMPANY_ADDR}<br/>Attn: {d['attn']}"),
                ("Project", d["project"]),
                ("Prepared by", f"{d['contact']}, {d['vendor']}"),
            ]
        ),
        p("1. Proposed solution", H2),
        p(d["solution"]),
        p("2. Price breakdown", H2),
        table(rows, [10, 82, 14, 32, 32], align_right_cols=(2, 3, 4)),
        p("3. Delivery timeline", H2),
        table([["Phase", "Duration"], *d["timeline"]], [120, 50]),
        p("4. Terms", H2),
        bullets(d["terms"]),
        p("5. Exclusions", H2),
        bullets(d["exclusions"]),
        Spacer(1, 8),
        p(f"For and on behalf of {d['vendor']}<br/><br/>______________________<br/>{d['contact']}<br/>{d['contact_title']}"),
    ]
    build(filename, d["vendor"], d["vendor_addr"], story)


# ---------------------------------------------------------------------------
# The data
# ---------------------------------------------------------------------------


def nimbus() -> None:
    project = "Nimbus Customer Portal"
    client = "Orchard & Vale Retail Bhd"
    request_form(
        "Nimbus Portal - Project Request Form.pdf",
        {
            "no": "PR-2026-014",
            "date": "2026-01-12",
            "project": project,
            "client": client,
            "requester": "Farah Iskandar, Head of Customer Experience",
            "sponsor": "Daniel Ooi, Chief Operating Officer",
            "lead": "Mei Ling Tan, Account Director",
            "priority": "High",
            "golive": "2026-06-30",
            "budget": "MYR 420,000 (design, build, test and 3 months hypercare)",
            "background": (
                "Orchard &amp; Vale runs 38 stores and an online shop. Customers currently call the service centre "
                "to check orders, book deliveries and claim warranty, which creates around 6,500 calls a month and "
                "an average wait of 11 minutes. The client wants a self-service portal on web and mobile web that "
                "lets customers do these tasks themselves."
            ),
            "objectives": [
                "Cut service-centre call volume by 35% within six months of go-live.",
                "Let customers track orders, reschedule deliveries and submit warranty claims online.",
                "Give store staff one view of a customer's orders and claims.",
                "Reach a customer satisfaction (CSAT) score of 4.3 / 5 for portal journeys.",
            ],
            "in_scope": [
                "Customer sign-up and sign-in (email + one-time password).",
                "Order history and live order tracking.",
                "Delivery booking and rescheduling with available time slots.",
                "Warranty claim submission with photo upload and status tracking.",
                "Staff back-office view for claims triage.",
            ],
            "out_scope": [
                "Native iOS / Android apps (planned for phase 2).",
                "Changes to the online shop checkout.",
                "Loyalty points redemption.",
            ],
            "requirements": [
                ["FR-01", "Customers sign in with email and a 6-digit one-time password.", "Must"],
                ["FR-02", "Customers see all orders from the last 24 months, store and online.", "Must"],
                ["FR-03", "Order tracking shows status, courier and expected delivery window.", "Must"],
                ["FR-04", "Customers can reschedule a delivery up to 24 hours before the slot.", "Must"],
                ["FR-05", "Warranty claim form with up to 5 photos (max 10 MB each).", "Must"],
                ["FR-06", "Customers get email and SMS updates when a claim changes status.", "Should"],
                ["FR-07", "Staff can filter, assign and comment on claims.", "Must"],
                ["FR-08", "Portal available in English and Bahasa Melayu.", "Should"],
                ["FR-09", "Live chat hand-off to the service centre.", "Could"],
            ],
            "nfr": [
                "Pages load in under 2.5 seconds on a 4G connection.",
                "99.5% monthly availability, excluding planned maintenance.",
                "PDPA-compliant handling of personal data; data hosted in Malaysia.",
                "WCAG 2.1 AA accessibility.",
                "Support 2,000 concurrent users at the November sale peak.",
            ],
            "users": (
                "About 180,000 registered customers, of whom 40,000 are expected to use the portal monthly. "
                "60 service-centre and store staff will use the back-office view."
            ),
            "integrations": [
                "Order data from the client's ERP (SAP Business One) through its REST service layer.",
                "Delivery slots from the logistics partner's booking API.",
                "SMS through the client's existing SMS gateway contract.",
                "Single sign-on for staff through Microsoft Entra ID.",
            ],
            "risks": [
                "The logistics partner's API has a rate limit of 10 requests per second; caching may be needed.",
                "ERP data quality: about 4% of older orders have no customer email.",
                "Go-live must avoid the November sale freeze (1 Nov - 15 Dec).",
                "Client UAT team is only available two days a week.",
            ],
            "milestones": [
                ["Requirements signed off", "2026-01-30"],
                ["SR1 - UI design review", "2026-02-20"],
                ["SR2 - technical design review", "2026-03-13"],
                ["SR3 - test case review", "2026-05-22"],
                ["Go-live", "2026-06-30"],
            ],
            "approvals": [
                ("Requester", "Farah Iskandar", "2026-01-12"),
                ("Sponsor", "Daniel Ooi", "2026-01-14"),
                ("Lumenfield account lead", "Mei Ling Tan", "2026-01-14"),
            ],
        },
    )
    sr1_doc(
        "Nimbus Portal - SR1 UI Design.pdf",
        {
            "no": "SR1-2026-014",
            "version": "1.2",
            "date": "2026-02-20",
            "project": project,
            "client": client,
            "request_ref": "PR-2026-014 (request date 2026-01-12)",
            "designer": "Aaron Lim, Lead Product Designer",
            "reviewers": "Farah Iskandar (client), Kavitha Rao (Lumenfield QA), Hafiz Rahman (tech lead)",
            "prototype": "Clickable prototype, 24 screens, shared on 2026-02-16",
            "outcome": "Approved with 6 actions",
            "principles": [
                "Three taps or fewer to reach any order, delivery or claim.",
                "Mobile first: designed at 375 px and scaled up to desktop.",
                "Plain language; no internal order codes shown to customers.",
                "Every status has a clear next step and an expected time.",
            ],
            "screens": [
                ["1", "Sign in", "Email and one-time password entry", "Approved"],
                ["2", "Home", "Open orders, upcoming deliveries and claims at a glance", "Approved"],
                ["3", "Order list", "Search and filter 24 months of orders", "Approved"],
                ["4", "Order detail", "Items, payment, courier and tracking timeline", "Changes"],
                ["5", "Reschedule delivery", "Pick a new slot from available windows", "Changes"],
                ["6", "New warranty claim", "3-step form with photo upload", "Approved"],
                ["7", "Claim detail", "Status timeline, messages and documents", "Approved"],
                ["8", "Profile", "Contact details, language, notifications", "Approved"],
                ["9", "Staff claims queue", "Filter, assign and bulk-update claims", "Changes"],
                ["10", "Staff customer view", "One customer's orders and claims", "Approved"],
            ],
            "navigation": (
                "Customers use a bottom tab bar on mobile (Home, Orders, Claims, Profile) and a left sidebar on "
                "desktop. Staff screens use a separate layout with a persistent filter panel. Breadcrumbs appear "
                "on desktop only. Deep links from email and SMS open the relevant order or claim directly."
            ),
            "style": [
                ("Typography", "Inter, 16 px base, 1.5 line height"),
                ("Colours", "Client brand green #2E7D5B as primary; neutral greys; status colours tested for contrast"),
                ("Components", "Built on the client's existing design kit, extended with timeline and slot picker"),
                ("Imagery", "Product thumbnails from ERP; no stock photography"),
            ],
            "a11y": [
                "All text meets 4.5:1 contrast; status is never shown by colour alone.",
                "Slot picker fully usable by keyboard and screen reader.",
                "Touch targets at least 44 x 44 px.",
            ],
            "feedback": [
                ["F-01", "Show the courier's tracking number with a copy button on order detail.", "Aaron Lim", "2026-02-27", "Open"],
                ["F-02", "Reschedule screen must show why a slot is unavailable.", "Aaron Lim", "2026-02-27", "Open"],
                ["F-03", "Add Bahasa Melayu text lengths to all mock-ups (labels run ~30% longer).", "Aaron Lim", "2026-03-04", "Open"],
                ["F-04", "Staff queue needs bulk status change for up to 50 claims.", "Hafiz Rahman", "2026-03-04", "Open"],
                ["F-05", "Confirm photo upload limits with infra (10 MB x 5).", "Hafiz Rahman", "2026-02-25", "Closed"],
                ["F-06", "Empty states for customers with no orders.", "Aaron Lim", "2026-02-27", "Open"],
            ],
            "decision": (
                "SR1 is approved with the six actions above. Development of screens 1-3 and 6-8 may start "
                "immediately; screens 4, 5 and 9 start once F-01, F-02 and F-04 are closed. The next review is "
                "SR2 (technical design) on 2026-03-13."
            ),
            "approvals": [
                ("Client product owner", "Farah Iskandar", "2026-02-20"),
                ("Lumenfield design lead", "Aaron Lim", "2026-02-20"),
                ("Lumenfield tech lead", "Hafiz Rahman", "2026-02-21"),
            ],
        },
    )
    sr3_doc(
        "Nimbus Portal - SR3 Test Cases.pdf",
        {
            "no": "SR3-2026-014",
            "version": "2.0",
            "date": "2026-05-22",
            "project": project,
            "client": client,
            "build": "Release candidate 1.0.0-rc3",
            "env": "UAT, https://uat.nimbus.example (Malaysia region)",
            "qa": "Kavitha Rao, QA Lead",
            "period": "2026-05-04 to 2026-05-20",
            "summary": (
                "System and user acceptance testing covered all must-have requirements from the project request "
                "and the screens approved at SR1. Two defects remain open, neither of them critical. Performance "
                "testing reached 2,400 concurrent users with a 95th-percentile page load of 2.1 seconds."
            ),
            "cases": [
                ["TC-01", "Sign in", "Customer signs in with a valid email and OTP", "Home screen shows open orders", "High", "Pass"],
                ["TC-02", "Sign in", "Wrong OTP entered 5 times", "Account locked for 15 minutes, message shown", "High", "Pass"],
                ["TC-03", "Orders", "Customer with 140 orders opens order list", "List loads in under 2.5 s, paged by 20", "High", "Pass"],
                ["TC-04", "Orders", "Order with split delivery", "Both shipments shown with own tracking", "Medium", "Pass"],
                ["TC-05", "Delivery", "Reschedule 30 hours before slot", "New slot saved, SMS sent", "High", "Pass"],
                ["TC-06", "Delivery", "Reschedule 20 hours before slot", "Blocked with reason shown", "High", "Pass"],
                ["TC-07", "Delivery", "Logistics API slow (> 5 s)", "Cached slots shown with notice", "Medium", "Fail"],
                ["TC-08", "Claims", "Submit claim with 5 photos of 9 MB", "Claim created, photos stored", "High", "Pass"],
                ["TC-09", "Claims", "Upload 11 MB photo", "Clear size error, form kept", "Medium", "Pass"],
                ["TC-10", "Claims", "Status change triggers email and SMS", "Both received within 2 minutes", "Medium", "Pass"],
                ["TC-11", "Staff", "Bulk update 50 claims", "All updated, audit log written", "High", "Pass"],
                ["TC-12", "Staff", "Staff signs in with Entra ID", "Staff layout shown, no customer menu", "High", "Pass"],
                ["TC-13", "Language", "Switch to Bahasa Melayu", "All labels translated, no truncation", "Medium", "Fail"],
                ["TC-14", "A11y", "Complete a claim with screen reader only", "All steps announced and usable", "Medium", "Pass"],
                ["TC-15", "Security", "Customer opens another customer's order URL", "403 page, attempt logged", "High", "Pass"],
                ["TC-16", "Load", "2,000 concurrent users for 30 minutes", "p95 under 2.5 s, no errors", "High", "Pass"],
            ],
            "defects": [
                ["D-118", "Cached delivery slots not shown when the logistics API times out; spinner never stops.", "Major", "Hafiz Rahman", "2026-06-05"],
                ["D-121", "Three Bahasa Melayu button labels truncated on 360 px screens.", "Minor", "Aaron Lim", "2026-06-03"],
            ],
            "exit": [
                "100% of high-priority cases executed; no open critical defects. (Met)",
                "At least 95% pass rate on high-priority cases. (Met: 100%)",
                "Major defects have an agreed fix date before go-live. (Met)",
                "Performance target of 2,000 concurrent users. (Met)",
            ],
            "recommendation": (
                "QA recommends go-live on 2026-06-30 on condition that D-118 is fixed and retested by "
                "2026-06-12. D-121 may be fixed in the first hypercare release."
            ),
            "approvals": [
                ("QA lead", "Kavitha Rao", "2026-05-22"),
                ("Client product owner", "Farah Iskandar", "2026-05-25"),
                ("Lumenfield delivery manager", "Siti Nurhaliza Azman", "2026-05-25"),
            ],
        },
    )
    signoff_doc(
        "Nimbus Portal - Project Sign-off.pdf",
        {
            "no": "SO-2026-014",
            "date": "2026-07-31",
            "project": project,
            "client": client,
            "po": "OV-PO-2026-0233",
            "golive": "2026-06-30",
            "value": "MYR 412,800 (within approved budget of MYR 420,000)",
            "deliverables": [
                ["Customer portal (web and mobile web)", "2026-06-30", "Live; 21,400 sign-ups in first month"],
                ["Staff claims back office", "2026-06-30", "60 staff trained"],
                ["Source code and deployment scripts", "2026-07-15", "Handed over to client Git repository"],
                ["Operations runbook", "2026-07-15", "Reviewed by client IT"],
                ["Hypercare (30 days)", "2026-07-30", "14 tickets, all closed"],
            ],
            "reviews": [
                ["Project request", "2026-01-12", "Approved (PR-2026-014)"],
                ["SR1 - UI design", "2026-02-20", "Approved with 6 actions, all closed"],
                ["SR2 - technical design", "2026-03-13", "Approved"],
                ["SR3 - test cases", "2026-05-22", "Approved, conditional on D-118 fix"],
            ],
            "outstanding": [
                "Live chat hand-off (FR-09, 'Could') moved to phase 2.",
                "Monthly CSAT report to be added to the support dashboard by 2026-08-31.",
            ],
            "warranty": (
                "Lumenfield provides a 90-day defect warranty from go-live (to 2026-09-28). After that, support "
                "continues under the annual maintenance agreement at MYR 6,500 per month, with a 4-hour response "
                "time for priority 1 incidents."
            ),
            "approvals": [
                ("Client sponsor", "Daniel Ooi", "2026-07-31"),
                ("Client product owner", "Farah Iskandar", "2026-07-31"),
                ("Lumenfield account director", "Mei Ling Tan", "2026-07-31"),
            ],
        },
    )


def harbor() -> None:
    project = "Harbor Inventory Tracker"
    client = "Lumenfield Systems - Internal Operations"
    request_form(
        "Harbor Inventory - Project Request Form.pdf",
        {
            "no": "PR-2026-021",
            "date": "2026-03-03",
            "project": project,
            "client": client,
            "requester": "Jason Wong, Operations Manager",
            "sponsor": "Priya Menon, Chief Financial Officer",
            "lead": "Siti Nurhaliza Azman, Delivery Manager",
            "priority": "Medium",
            "golive": "2026-09-15",
            "budget": "MYR 150,000 (external vendor build) plus 2 internal staff part-time",
            "background": (
                "Lumenfield keeps about 1,900 laptops, phones, test devices and network items across three "
                "offices and a warehouse in Port Klang. Stock is tracked in spreadsheets, and the last audit "
                "could not find 7% of assets. The team needs one tracker with barcode scanning."
            ),
            "objectives": [
                "Know where every asset is, and who has it, at any time.",
                "Cut the yearly stock-take from 6 days to 1 day.",
                "Reduce lost or unaccounted assets below 1%.",
            ],
            "in_scope": [
                "Asset register with categories, serial numbers and purchase data.",
                "Barcode / QR scanning from a phone browser for check-in and check-out.",
                "Assignment of assets to staff, with return reminders.",
                "Stock-take mode and discrepancy report.",
            ],
            "out_scope": [
                "Software licence tracking.",
                "Integration with the payroll system.",
            ],
            "requirements": [
                ["FR-01", "Register an asset with tag, category, serial, location and cost.", "Must"],
                ["FR-02", "Scan a QR tag with a phone camera to open the asset.", "Must"],
                ["FR-03", "Check out an asset to a staff member and back in.", "Must"],
                ["FR-04", "Email reminder 3 days before a loan is due back.", "Should"],
                ["FR-05", "Stock-take mode lists missing and unexpected items per location.", "Must"],
                ["FR-06", "Export the register to Excel for finance.", "Must"],
                ["FR-07", "Depreciation value per asset (straight line).", "Could"],
            ],
            "nfr": [
                "Works offline in the warehouse for up to 2 hours and syncs later.",
                "Staff sign in with company Microsoft accounts.",
                "Audit trail kept for 7 years.",
            ],
            "users": "About 25 operations and IT staff; 300 staff receive reminders.",
            "integrations": [
                "Microsoft Entra ID for sign-in.",
                "Import of the current spreadsheets (about 1,900 rows).",
            ],
            "risks": [
                "Warehouse Wi-Fi is unreliable, so offline support is essential.",
                "Asset tags must be printed and attached before go-live (about 2 weeks of effort).",
                "Vendor not yet selected; two quotations received.",
            ],
            "milestones": [
                ["Vendor selected", "2026-04-10"],
                ["SR1 - UI design review", "2026-05-08"],
                ["SR3 - test case review", "2026-08-21"],
                ["Go-live", "2026-09-15"],
            ],
            "approvals": [
                ("Requester", "Jason Wong", "2026-03-03"),
                ("Sponsor", "Priya Menon", "2026-03-05"),
            ],
        },
    )
    sr1_doc(
        "Harbor Inventory - SR1 UI Design.pdf",
        {
            "no": "SR1-2026-021",
            "version": "1.0",
            "date": "2026-05-08",
            "project": project,
            "client": client,
            "request_ref": "PR-2026-021 (request date 2026-03-03)",
            "designer": "Nadia Karim, UX Designer (Copperleaf Solutions)",
            "reviewers": "Jason Wong (operations), Kavitha Rao (QA), Ravi Subramaniam (IT)",
            "prototype": "Clickable prototype, 12 screens, shared on 2026-05-04",
            "outcome": "Changes required - re-review on 2026-05-22",
            "principles": [
                "Scanning first: the camera opens in one tap from every screen.",
                "Large touch targets for use with gloves in the warehouse.",
                "Show sync status clearly when offline.",
            ],
            "screens": [
                ["1", "Scan", "Camera view that opens the scanned asset", "Approved"],
                ["2", "Asset detail", "Details, holder, history and actions", "Approved"],
                ["3", "Check out", "Pick a staff member and due date", "Changes"],
                ["4", "Asset register", "Search and filter all assets", "Approved"],
                ["5", "Stock-take", "Location checklist with scanned / missing counts", "Changes"],
                ["6", "Discrepancy report", "Missing and unexpected assets per location", "Rejected"],
                ["7", "Offline queue", "Pending changes waiting to sync", "Approved"],
            ],
            "navigation": (
                "A floating Scan button is always visible. Other screens sit under a simple top menu: Register, "
                "Stock-take, Reports. On desktop the register opens as a table with a side panel for details."
            ),
            "style": [
                ("Typography", "System font, 17 px base for readability on the warehouse floor"),
                ("Colours", "Lumenfield blue #1C4F7A, high-contrast status colours"),
                ("Components", "Vendor's own component library; to be aligned with Lumenfield brand"),
            ],
            "a11y": [
                "Minimum 48 x 48 px touch targets.",
                "Scan results announced by sound and vibration as well as on screen.",
            ],
            "feedback": [
                ["F-01", "Check-out must allow choosing a team, not only a person.", "Nadia Karim", "2026-05-15", "Open"],
                ["F-02", "Stock-take needs a way to mark an item as damaged.", "Nadia Karim", "2026-05-15", "Open"],
                ["F-03", "Discrepancy report must group by location and show cost impact.", "Nadia Karim", "2026-05-18", "Open"],
                ["F-04", "Confirm offline storage limit on older Android phones.", "Ravi Subramaniam", "2026-05-15", "Open"],
            ],
            "decision": (
                "SR1 is not yet approved. The design team will update screens 3, 5 and 6 and present them again "
                "on 2026-05-22. Development of screens 1, 2, 4 and 7 may start now."
            ),
            "approvals": [
                ("Operations manager", "Jason Wong", "2026-05-08"),
                ("Vendor design lead", "Nadia Karim", "2026-05-08"),
            ],
        },
    )
    # Two vendor quotations for the same scope, to try #compare.
    quotation(
        "Harbor Inventory - Quotation - Brightline Digital.pdf",
        {
            "vendor": "Brightline Digital Works Sdn Bhd",
            "vendor_addr": "B-3-7 Plaza Damas Utara, 50480 Kuala Lumpur",
            "no": "BDW-Q-26-0412",
            "date": "2026-03-20",
            "valid": "2026-04-30",
            "attn": "Jason Wong, Operations Manager",
            "project": project,
            "contact": "Eric Chandran",
            "contact_title": "Business Development Manager",
            "solution": (
                "A progressive web app built on our ready-made asset module, customised for Lumenfield. "
                "Hosted on our managed cloud (Malaysia region). Offline mode included. Licence is per user."
            ),
            "items": [
                ("Discovery and UI design workshops (SR1 included)", 1, 14000.00),
                ("Asset module licence, first year (30 users)", 30, 1100.00),
                ("Customisation and integration with Entra ID", 1, 38000.00),
                ("Offline sync add-on", 1, 12000.00),
                ("Data migration of 1,900 assets", 1, 6500.00),
                ("QR tag printing (2,000 tags, weatherproof)", 2000, 1.80),
                ("Training (2 sessions) and documentation", 1, 4500.00),
                ("Managed hosting, first year", 12, 950.00),
            ],
            "tax_rate": 0.08,
            "timeline": [
                ["Discovery and design", "3 weeks"],
                ["Build and integration", "8 weeks"],
                ["Testing and UAT", "3 weeks"],
                ["Go-live and hypercare", "2 weeks"],
            ],
            "terms": [
                "Payment: 30% on order, 40% on UAT start, 30% on go-live.",
                "Licence and hosting renew yearly at the same rate (MYR 44,400 per year).",
                "Warranty: 60 days from go-live.",
                "Support: business hours, 8-hour response for priority 1.",
            ],
            "exclusions": [
                "Handheld scanners and phones.",
                "Changes after SR1 sign-off are charged at MYR 1,200 per day.",
            ],
        },
    )
    quotation(
        "Harbor Inventory - Quotation - Copperleaf Solutions.pdf",
        {
            "vendor": "Copperleaf Solutions Sdn Bhd",
            "vendor_addr": "17 Jalan PJU 7/3, Mutiara Damansara, 47800 Petaling Jaya",
            "no": "CLS-2026-088",
            "date": "2026-03-24",
            "valid": "2026-05-24",
            "attn": "Jason Wong, Operations Manager",
            "project": project,
            "contact": "Lim Wei Jie",
            "contact_title": "Solutions Director",
            "solution": (
                "A custom-built web app that Lumenfield owns outright, with source code handed over. Deployed "
                "to Lumenfield's own Azure subscription. Offline-first design using a local database on the phone."
            ),
            "items": [
                ("UX research and UI design (SR1 included)", 1, 18500.00),
                ("Application development (fixed price)", 1, 72000.00),
                ("Offline-first sync engine", 1, 9000.00),
                ("Entra ID single sign-on", 1, 4000.00),
                ("Data migration of 1,900 assets", 1, 5000.00),
                ("Test cases and SR3 test execution", 1, 8500.00),
                ("Training (3 sessions) and admin guide", 1, 3000.00),
            ],
            "tax_rate": 0.08,
            "timeline": [
                ["UX research and design", "4 weeks"],
                ["Development", "10 weeks"],
                ["Testing and UAT", "3 weeks"],
                ["Go-live and hypercare", "4 weeks"],
            ],
            "terms": [
                "Payment: 20% on order, 30% at SR1 approval, 30% at SR3 approval, 20% on sign-off.",
                "No licence fees; Lumenfield owns the source code.",
                "Azure hosting paid by Lumenfield directly (estimated MYR 600 per month).",
                "Warranty: 6 months from go-live.",
                "Optional support retainer: MYR 3,200 per month, 4-hour response for priority 1.",
            ],
            "exclusions": [
                "QR tag printing (can be arranged at cost).",
                "Azure subscription and hosting fees.",
            ],
        },
    )


def kestrel() -> None:
    request_form(
        "Kestrel Field Service - Project Request Form.pdf",
        {
            "no": "PR-2026-033",
            "date": "2026-10-19",
            "project": "Kestrel Field Service App",
            "client": "Teratai Cooling Services Sdn Bhd",
            "requester": "Azlan Hashim, Service Operations Lead",
            "sponsor": "Grace Teoh, Managing Director",
            "lead": "Mei Ling Tan, Account Director",
            "priority": "High",
            "golive": "2027-03-31",
            "budget": "MYR 280,000 to 320,000",
            "background": (
                "Teratai services air-conditioning units for about 1,200 commercial customers with 85 technicians. "
                "Jobs are dispatched by WhatsApp and paper job sheets, which are typed in at month end. Invoices go "
                "out 3-5 weeks after the work, and parts usage is often not recorded."
            ),
            "objectives": [
                "Send invoices within 2 days of job completion.",
                "Record every part used against a job.",
                "Give customers a signed digital service report on the spot.",
                "Plan technician routes to fit one more job per day per technician.",
            ],
            "in_scope": [
                "Technician mobile app (Android) with offline job sheets.",
                "Dispatcher web console with map and drag-and-drop scheduling.",
                "Digital service report with photos and customer signature.",
                "Parts usage and van stock per technician.",
            ],
            "out_scope": [
                "Accounting system replacement (invoices are pushed to the existing system).",
                "Customer self-booking portal.",
            ],
            "requirements": [
                ["FR-01", "Dispatcher assigns jobs on a map and calendar.", "Must"],
                ["FR-02", "Technician sees today's jobs offline with address and history.", "Must"],
                ["FR-03", "Service report with checklist, photos and signature, emailed as PDF.", "Must"],
                ["FR-04", "Parts used are deducted from van stock.", "Must"],
                ["FR-05", "Completed jobs are sent to the accounting system for invoicing.", "Must"],
                ["FR-06", "Suggested route order for the day.", "Should"],
                ["FR-07", "Preventive maintenance contracts create jobs automatically.", "Should"],
            ],
            "nfr": [
                "Works offline for a full working day.",
                "Runs on technicians' existing mid-range Android phones.",
                "Customer data stays in Malaysia.",
            ],
            "users": "85 technicians, 6 dispatchers, 4 managers; about 2,600 jobs per month.",
            "integrations": [
                "Invoices to the client's accounting system (AutoCount) through CSV import or API.",
                "Google Maps for addresses and routing.",
            ],
            "risks": [
                "Technicians have mixed experience with apps; training and a simple UI are essential.",
                "AutoCount API access must be confirmed by the client's accountant.",
                "Go-live should avoid the hot season peak in April-May.",
            ],
            "milestones": [
                ["Requirements signed off", "2026-11-20"],
                ["SR1 - UI design review", "2026-12-18"],
                ["SR3 - test case review", "2027-03-05"],
                ["Go-live", "2027-03-31"],
            ],
            "approvals": [
                ("Requester", "Azlan Hashim", "2026-10-19"),
                ("Sponsor", "Grace Teoh", "2026-10-21"),
                ("Lumenfield account lead", "Mei Ling Tan", "2026-10-21"),
            ],
        },
    )


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    nimbus()
    harbor()
    kestrel()
