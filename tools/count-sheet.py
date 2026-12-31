#!/usr/bin/env python3
"""Count sheet PDF for the inventory email.

  python3 -I tools/count-sheet.py digest.json out.pdf

digest.json is the inv_watch_state 'digest' row (or the snapshot the email
task takes): it needs `date` and `sheet`. One row per location, grouped by
area (the letters the location starts with), with the item number from the email. It prints what the system shows and
never an expected count. Needs reportlab.
"""
import json, re, sys
from xml.sax.saxutils import escape
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import inch
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, KeepTogether

NAVY, LIGHT, GRID = colors.HexColor("#1F3A5F"), colors.HexColor("#EEF2F7"), colors.HexColor("#9AA7B5")
ST = lambda n, **k: ParagraphStyle(n, fontName=k.pop("fontName", "Helvetica"), **k)
TITLE = ST("t", fontName="Helvetica-Bold", fontSize=18, leading=22, textColor=NAVY)
SUB = ST("s", fontSize=11, leading=15)
AREA = ST("a", fontName="Helvetica-Bold", fontSize=13, leading=17, textColor=NAVY)
CELL = ST("c", fontSize=11, leading=13.5)
BOLD = ST("b", fontName="Helvetica-Bold", fontSize=11.5, leading=14)
NUM = ST("n", fontName="Helvetica-Bold", fontSize=12, leading=14, alignment=1)
HEAD = ST("h", fontName="Helvetica-Bold", fontSize=10.5, leading=13, textColor=colors.white)
HEADC = ST("hc", parent=HEAD, fontName="Helvetica-Bold", fontSize=10.5, leading=13, textColor=colors.white, alignment=1)


def area(loc):
    """LM0302 -> LM, SP0101 -> SP. Anything else (RECEIVING, QCBULK, 1004) is Other."""
    m = re.match(r"^([A-Z]{1,4})\d{4}", loc) or re.match(r"^(ALT|BB|SP|LM)", loc)
    return m.group(1) if m else "Other"


def qty(v):
    v = float(v or 0)
    return f"{v:,.0f}" if v == int(v) else f"{v:,.2f}"


def main(src, out):
    d = json.load(open(src, encoding="utf-8"))
    y, m, day = d["date"].split("-")
    when = f"{int(m)}/{int(day)}/{y}"
    groups = {}
    for it in d.get("sheet") or []:
        for r in it["rows"]:
            groups.setdefault(area(r["location"]), []).append((r["location"], it, r))
    if not groups:
        sys.exit("nothing to count")
    items = len({it["n"] for g in groups.values() for _, it, _ in g})
    locs = sum(len(g) for g in groups.values())
    W = [0.5, 0.95, 1.1, 2.55, 0.8, 1.15, 2.95]
    P = lambda s, st=CELL: Paragraph(escape(str(s)), st)
    head = [P("Item", HEADC), P("Location", HEAD), P("Part", HEAD), P("Description", HEAD), P("System", HEADC), P("Counted", HEADC), P("What to check", HEAD)]
    story = [Paragraph("Landmaster Inventory Check Sheet", TITLE),
             Paragraph(f"{when} &nbsp;&nbsp; {items} item{'s' * (items != 1)}, {locs} location{'s' * (locs != 1)}. Item numbers match the email. If a location is empty, write 0.", SUB),
             Spacer(1, 8),
             Paragraph("Counted by: ______________________________ &nbsp;&nbsp;&nbsp;&nbsp; Date: ____________________", SUB), Spacer(1, 6)]
    for a in sorted(groups, key=lambda x: (x == "Other", x)):
        rows = [head]
        for loc, it, r in sorted(groups[a], key=lambda x: (x[0], x[1]["n"])):
            note = r.get("check") or ""
            if it.get("asked"):
                note += f" Asked before, on {it['asked']}."
            rows.append([P(it["n"], NUM), P(loc, BOLD), P(it["pn"], BOLD), P(it.get("desc") or ""), P(qty(r["system"]), NUM), "", P(note.strip())])
        t = Table(rows, colWidths=[w * inch for w in W], rowHeights=None, repeatRows=1)
        t.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.75, GRID), ("BACKGROUND", (0, 0), (-1, 0), NAVY), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                               ("TOPPADDING", (0, 1), (-1, -1), 6), ("BOTTOMPADDING", (0, 1), (-1, -1), 6), ("BACKGROUND", (4, 1), (4, -1), LIGHT), ("BOX", (5, 1), (5, -1), 1.5, colors.black),
                               ("LINEBELOW", (5, 1), (5, -1), 1.2, colors.black)]))
        title = Paragraph("Other locations" if a == "Other" else f"{escape(a)} locations", AREA)
        story += [KeepTogether([title, Spacer(1, 3), t, Spacer(1, 9)])] if len(rows) <= 4 else [title, Spacer(1, 3), t, Spacer(1, 9)]
    line = "_" * 108
    story.append(KeepTogether([Paragraph("Notes", AREA)] + [Paragraph(line, ST("l", fontSize=11, leading=22, textColor=GRID)) for _ in range(3)]))

    def foot(c, doc):
        c.setFont("Helvetica", 9)
        c.setFillColor(colors.HexColor("#55606E"))
        c.drawString(0.5 * inch, 0.32 * inch, f"Landmaster Inventory Check Sheet, {when}")
        c.drawRightString(10.5 * inch, 0.32 * inch, f"Page {doc.page}")
    SimpleDocTemplate(out, pagesize=landscape(letter), leftMargin=0.5 * inch, rightMargin=0.5 * inch, topMargin=0.5 * inch, bottomMargin=0.55 * inch,
                      title=f"Landmaster Inventory Check Sheet {when}", author="Landmaster").build(story, onFirstPage=foot, onLaterPages=foot)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
