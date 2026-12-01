"""Weekly and monthly PDF reports.

Weekly (Monday morning, for Mon-Sun just gone) and monthly (1st of the month, for the month just gone).
Saved under DATA_DIR/reports/ and sent as a notification; tapping it opens the PDF (a signed link, so it opens
straight away without logging in). Every report is also listed on the Energy tab.

Contents: what it cost (vs the period before), daily use chart, Economy 7 use, heating (boiler hours, hours
heated with nobody in, temperatures, gas per degree-day - how efficiently the flat was heated for the weather),
who was home, what the smart features did, appliances, comfort learned, the best tariff deal, and to-dos.
"""
import hashlib
import hmac
import json
import os
import statistics
import time
from datetime import date, datetime, timedelta

from reportlab.graphics.charts.barcharts import VerticalBarChart
from reportlab.graphics.shapes import Drawing, String
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from . import db
from .config import DATA_DIR, PEOPLE, SESSION_SECRET

REPORTS = os.path.join(DATA_DIR, "reports")
ORANGE, BLUE, GREY, DARK = colors.HexColor("#ff7a2f"), colors.HexColor("#3b82f6"), colors.HexColor("#6b7280"), colors.HexColor("#111827")
LIGHT = colors.HexColor("#f3f4f6")
BASE = 15.5


# ---------- numbers ----------
def stats(s: int, e: int) -> dict:
    from .bright import tariff_settings, _in_window
    t = tariff_settings()
    with db._lock:
        elec = db._conn.execute("SELECT ts, kwh FROM energy WHERE fuel='electricity' AND kwh>0 AND ts>=? AND ts<?", (s, e)).fetchall()
        gas = db._conn.execute("SELECT ts, kwh FROM energy WHERE fuel='gas' AND ts>=? AND ts<?", (s, e)).fetchall()
        rd = db._conn.execute("SELECT ts, indoor_temp, outdoor_temp, boiler_on, people_home, kids_lights_on, hold FROM readings "
                              "WHERE ts>=? AND ts<?", (s, e)).fetchall()
        ev = db._conn.execute("SELECT ts, detail FROM events WHERE kind='presence' AND ts<? ORDER BY ts", (e,)).fetchall()
    have_days = sorted({datetime.fromtimestamp(ts).date() for ts, _ in elec})
    per_day = {d: {"e": 0.0, "g": 0.0} for d in have_days}
    night = peak = 0.0
    for ts, v in elec:
        dt = datetime.fromtimestamp(ts)
        per_day[dt.date()]["e"] += v
        if _in_window(ts, t["night_start"], t["night_end"]):
            night += v
        elif 16 <= dt.hour < 19:
            peak += v
    for ts, v in gas:
        d = datetime.fromtimestamp(ts).date()
        if d in per_day:
            per_day[d]["g"] += v
    n = len(have_days)
    total_e = sum(x["e"] for x in per_day.values())
    total_g = sum(x["g"] for x in per_day.values())
    cost_e_units = ((total_e - night) * t["day_rate"] + night * t["night_rate"]) / 100
    cost_g_units = total_g * t["gas_rate"] / 100
    standing = n * (t["e7_standing"] + t["gas_standing"]) / 100
    step = 5 / 60
    boiler = sum(step for r in rd if r[3])
    empty = sum(step for r in rd if r[3] and not r[4] and not r[5] and not r[6])
    indoor = [r[1] for r in rd if r[1] is not None]
    outdoor = [r[2] for r in rd if r[2] is not None]
    # degree days from the readings (daily mean outdoor)
    od = {}
    for r in rd:
        if r[2] is not None:
            od.setdefault(datetime.fromtimestamp(r[0]).date(), []).append(r[2])
    dd = sum(max(0, BASE - statistics.mean(v)) for d, v in od.items() if d in per_day)
    # who was home: replay arrive/leave
    home_h = {}
    for p in PEOPLE:
        mine = [(ts, json.loads(d).get("home")) for ts, d in ev if json.loads(d).get("person") == p]
        state = None
        for ts, h in mine:
            if ts <= s:
                state = h
        hrs, t0 = 0.0, s
        for ts, h in [m for m in mine if s < m[0] < e] + [(e, None)]:
            if state:
                hrs += (ts - t0) / 3600
            state, t0 = h, ts
        home_h[p] = round(hrs) if mine else None
    return {
        "days": n, "daily": [(d.strftime("%d"), round(per_day[d]["e"], 1), round(per_day[d]["g"], 1)) for d in have_days],
        "elec_kwh": round(total_e, 1), "gas_kwh": round(total_g, 1), "night_kwh": round(night, 1), "peak_kwh": round(peak, 1),
        "night_share": night / total_e if total_e else None,
        "cost_e": round(cost_e_units + n * t["e7_standing"] / 100, 2), "cost_g": round(cost_g_units + n * t["gas_standing"] / 100, 2),
        "standing": round(standing, 2), "cost": round(cost_e_units + cost_g_units + standing, 2),
        "night_saving": round(night * (t["day_rate"] - t["night_rate"]) / 100, 2),
        "boiler_h": round(boiler, 1), "empty_h": round(empty, 1),
        "indoor_avg": round(statistics.mean(indoor), 1) if indoor else None,
        "outdoor_avg": round(statistics.mean(outdoor), 1) if outdoor else None,
        "outdoor_min": round(min(outdoor), 1) if outdoor else None,
        "degree_days": round(dd, 1), "gas_per_dd": round(total_g / dd, 2) if dd > 3 else None,
        "home_h": home_h, "period_h": round((e - s) / 3600),
    }


def _delta(a, b, money=False, lower_better=True):
    if a is None or b in (None, 0):
        return ""
    d = (a - b) / b * 100
    good = (d < 0) == lower_better
    col = "#15803d" if good else "#b91c1c"
    return f'<font color="{col}">{"-" if d < 0 else "+"}{abs(d):.0f}%</font>'


# ---------- PDF ----------
def _styles():
    ss = getSampleStyleSheet()
    return {
        "h1": ParagraphStyle("h1", parent=ss["Title"], fontName="Helvetica-Bold", fontSize=20, textColor=DARK, alignment=0, spaceAfter=2),
        "sub": ParagraphStyle("sub", parent=ss["Normal"], fontSize=9.5, textColor=GREY, spaceAfter=10),
        "h2": ParagraphStyle("h2", parent=ss["Heading2"], fontName="Helvetica-Bold", fontSize=12.5, textColor=DARK, spaceBefore=12, spaceAfter=6),
        "p": ParagraphStyle("p", parent=ss["Normal"], fontSize=9.5, leading=13, textColor=DARK),
        "small": ParagraphStyle("small", parent=ss["Normal"], fontSize=8, leading=10.5, textColor=GREY),
        "big": ParagraphStyle("big", parent=ss["Normal"], fontName="Helvetica-Bold", fontSize=18, leading=21, textColor=DARK),
        "lab": ParagraphStyle("lab", parent=ss["Normal"], fontSize=8, textColor=GREY),
    }


def _table(rows, widths, header=True):
    t = Table(rows, colWidths=widths)
    st = [("FONT", (0, 0), (-1, -1), "Helvetica", 9), ("TEXTCOLOR", (0, 0), (-1, -1), DARK),
          ("ALIGN", (1, 0), (-1, -1), "RIGHT"), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
          ("LINEBELOW", (0, 0), (-1, -1), 0.3, colors.HexColor("#e5e7eb")), ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]
    if header:
        st += [("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 8.5), ("TEXTCOLOR", (0, 0), (-1, 0), GREY)]
    t.setStyle(TableStyle(st))
    return t


def _chart(daily, width):
    d = Drawing(width, 150)
    if not daily:
        d.add(String(10, 70, "No meter data for this period yet", fontSize=9, fillColor=GREY))
        return d
    c = VerticalBarChart()
    c.x, c.y, c.width, c.height = 30, 25, width - 40, 110
    c.data = [[x[1] for x in daily], [x[2] for x in daily]]
    c.categoryAxis.categoryNames = [x[0] for x in daily]
    c.categoryAxis.labels.fontSize = 6.5
    c.valueAxis.labels.fontSize = 7
    c.valueAxis.valueMin = 0
    c.bars[0].fillColor, c.bars[1].fillColor = BLUE, ORANGE
    c.bars.strokeWidth = 0
    c.groupSpacing, c.barSpacing = 2, 0.5
    d.add(c)
    d.add(String(30, 140, "kWh per day", fontSize=7, fillColor=GREY))
    from reportlab.graphics.shapes import Rect
    d.add(Rect(width - 160, 139, 7, 7, fillColor=BLUE, strokeWidth=0))
    d.add(String(width - 150, 140, "electricity", fontSize=7.5, fillColor=DARK))
    d.add(Rect(width - 90, 139, 7, 7, fillColor=ORANGE, strokeWidth=0))
    d.add(String(width - 80, 140, "gas", fontSize=7.5, fillColor=DARK))
    return d


def build(kind: str, s: int, e: int, ps: int, pe: int, label: str, prev_label: str) -> str:
    from . import comfort, thermal, connectlife, insights
    os.makedirs(REPORTS, exist_ok=True)
    now, prev = stats(s, e), stats(ps, pe)
    S = _styles()
    name = f"{kind}-{datetime.fromtimestamp(s):%Y-%m-%d}.pdf"
    path = os.path.join(REPORTS, name)
    doc = SimpleDocTemplate(path, pagesize=A4, leftMargin=16 * mm, rightMargin=16 * mm, topMargin=14 * mm, bottomMargin=14 * mm,
                            title=f"Home energy report - {label}", author="Home Energy")
    W = A4[0] - 32 * mm
    f = []
    f.append(Paragraph(f"Home energy report - {label}", S["h1"]))
    f.append(Paragraph(f"{'Weekly' if kind == 'weekly' else 'Monthly'} report · compared with {prev_label} · "
                       f"made {datetime.now():%d %b %Y %H:%M} · {now['days']} days of meter data", S["sub"]))

    # Key figures
    def box(lab, val, sub):
        return [Paragraph(lab, S["lab"]), Paragraph(val, S["big"]), Paragraph(sub, S["small"])]
    per_day = now["cost"] / now["days"] if now["days"] else 0
    boxes = [box("Total cost", f"£{now['cost']:.2f}", f"{_delta(now['cost'], prev['cost'], True)} vs £{prev['cost']:.2f}"),
             box("Electricity", f"£{now['cost_e']:.2f}", f"{now['elec_kwh']} kWh {_delta(now['elec_kwh'], prev['elec_kwh'])}"),
             box("Gas", f"£{now['cost_g']:.2f}", f"{now['gas_kwh']} kWh {_delta(now['gas_kwh'], prev['gas_kwh'])}"),
             box("Per day", f"£{per_day:.2f}", f"incl. £{now['standing']:.2f} standing")]
    kt = Table([[b for b in boxes]], colWidths=[W / 4] * 4)
    kt.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), LIGHT), ("BOX", (0, 0), (-1, -1), 0, colors.white),
                            ("INNERGRID", (0, 0), (-1, -1), 4, colors.white), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                            ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8)]))
    # each cell holds a list of paragraphs
    kt = Table([[boxes[0], boxes[1], boxes[2], boxes[3]]], colWidths=[W / 4] * 4)
    kt.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), LIGHT), ("INNERGRID", (0, 0), (-1, -1), 4, colors.white),
                            ("VALIGN", (0, 0), (-1, -1), "TOP"), ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8)]))
    f.append(kt)

    f.append(Paragraph("Daily use", S["h2"]))
    f.append(_chart(now["daily"], W))

    # Economy 7
    f.append(Paragraph("Economy 7", S["h2"]))
    ns = now["night_share"]
    f.append(_table([["", label, prev_label],
                     ["Used on the cheap night rate", f"{ns * 100:.0f}%" if ns is not None else "–",
                      f"{prev['night_share'] * 100:.0f}%" if prev["night_share"] is not None else "–"],
                     ["Night-rate kWh", f"{now['night_kwh']}", f"{prev['night_kwh']}"],
                     ["Saved by using the night rate", f"£{now['night_saving']:.2f}", f"£{prev['night_saving']:.2f}"],
                     ["Used 4-7pm (the busiest, most expensive time)", f"{now['peak_kwh']} kWh", f"{prev['peak_kwh']} kWh"]],
                    [W * 0.5, W * 0.25, W * 0.25]))

    # Heating
    f.append(Paragraph("Heating", S["h2"]))
    f.append(_table([["", label, prev_label],
                     ["Boiler running", f"{now['boiler_h']} h", f"{prev['boiler_h']} h"],
                     ["Heating with nobody home", f"{now['empty_h']} h", f"{prev['empty_h']} h"],
                     ["Average indoor / outdoor", f"{now['indoor_avg'] or '–'}° / {now['outdoor_avg'] or '–'}°",
                      f"{prev['indoor_avg'] or '–'}° / {prev['outdoor_avg'] or '–'}°"],
                     ["Coldest outside", f"{now['outdoor_min'] if now['outdoor_min'] is not None else '–'}°",
                      f"{prev['outdoor_min'] if prev['outdoor_min'] is not None else '–'}°"],
                     ["Heating demand (degree-days)", f"{now['degree_days']}", f"{prev['degree_days']}"],
                     [Paragraph("Gas per degree-day <font size=7 color='#6b7280'>(lower = heated more efficiently for the weather)</font>", S["p"]),
                      f"{now['gas_per_dd'] or '–'} kWh {_delta(now['gas_per_dd'], prev['gas_per_dd']) and ''}", f"{prev['gas_per_dd'] or '–'} kWh"]],
                    [W * 0.5, W * 0.25, W * 0.25]))

    # Home
    rows = [["Who was home", label, prev_label]]
    for p in PEOPLE:
        a, b = now["home_h"].get(p), prev["home_h"].get(p)
        rows.append([p, f"{a} h of {now['period_h']}" if a is not None else "–", f"{b} h of {prev['period_h']}" if b is not None else "–"])
    f.append(Spacer(1, 6))
    f.append(_table(rows, [W * 0.5, W * 0.25, W * 0.25]))

    # Smart features
    days = max(1, round((e - s) / 86400))
    try:
        r = thermal.report(days)
        c = r["counts"]
        f.append(KeepTogether([Paragraph("What the app did", S["h2"]), _table([["", "Times", "Saved (est.)"],
                         ["Coasting (switched down early)", str(c["coasting"]), f"£{r['saved'].get('coasting', 0):.2f}"],
                         ["Boosts trimmed to your comfort", str(c["trimmed"]), f"£{r['saved'].get('trimmed', 0):.2f}"],
                         ["Open-window pauses", str(c["window"]), f"£{r['saved'].get('window', 0):.2f}"],
                         ["Empty-flat turn-downs", str(c["setbacks"]), f"£{r['saved'].get('suggestions', 0):.2f}"],
                         ["Clothes dried on the cheap rate", f"{c.get('dehum_cheap_h', 0):.1f} h", f"£{r['saved'].get('dehumidifier', 0):.2f}"],
                         ["Kids up early - warmed", str(c["early_on"]), "comfort"],
                         ["Total", "", f"£{r['saved_total']:.2f}"]],
                        [W * 0.5, W * 0.25, W * 0.25])]))
    except Exception:
        pass

    # Appliances
    try:
        runs = [x for x in db.get_state("wash_runs", []) if s <= x["start"] < e]
        if runs:
            f.append(Paragraph("Washer-dryer", S["h2"]))
            f.append(Paragraph(f"{len(runs)} washes ({sum(x['dried'] for x in runs)} with drying), "
                               f"{sum(not x['night'] for x in runs)} on the day rate.", S["p"]))
    except Exception:
        pass

    # Comfort + tariff
    try:
        est = comfort.estimates()
        rows = [["", "Morning", "Day", "Evening", "Night"]]
        for p, x in est.items():
            rows.append([p] + [f"{x['by_period'][k]['temp']}°" for k in ("morning", "day", "evening", "night")])
        f.append(KeepTogether([Paragraph("Comfort it has learned", S["h2"]), _table(rows, [W * 0.32] + [W * 0.17] * 4)]))
    except Exception:
        pass
    sc = db.get_state("tariff_scan")
    if sc and sc.get("current"):
        cur = (sc["current"].get("elec") or 0) + (sc["current"].get("gas") or 0)
        best = None
        sup = {}
        for x in sc.get("elec", []):
            if not x["blocked"]:
                sup.setdefault(x["supplier"], {}).setdefault("e", x)
        for x in sc.get("gas", []):
            if not x["blocked"]:
                sup.setdefault(x["supplier"], {}).setdefault("g", x)
        for k, v in sup.items():
            if "e" in v and "g" in v and (best is None or v["e"]["year"] + v["g"]["year"] < best[1]):
                best = (k, v["e"]["year"] + v["g"]["year"], v)
        f.append(Paragraph("Your tariff", S["h2"]))
        txt = f"Your British Gas deal works out at about <b>£{cur:,.0f} a year</b> on your own use."
        if best and cur - best[1] > 20:
            txt += f" The cheapest deal open to you is <b>{best[0]}</b> ({best[2]['e']['name']} + {best[2]['g']['name']}) at about £{best[1]:,.0f} - roughly <b>£{cur - best[1]:,.0f} a year less</b> (check exit fees)."
        else:
            txt += " No deal from Octopus, EDF or E.ON Next would save you much right now."
        f.append(Paragraph(txt, S["p"]))

    try:
        items = [i for i in insights.build(True, True) if i["level"] in ("todo", "tip")][:6]
        if items:
            f.append(Paragraph("Things worth doing", S["h2"]))
            for i in items:
                f.append(Paragraph(f"{'<font color=\"#b91c1c\">To do:</font>' if i['level'] == 'todo' else '-'} <b>{i['title']}</b>" + (f" - {i['detail']}" if i.get("detail") else ""), S["p"]))
    except Exception:
        pass

    f.append(Spacer(1, 10))
    f.append(Paragraph("Costs use your current British Gas prices including standing charges. Savings from the app's smart features are "
                       "estimates from the learned heating model and your gas price.", S["small"]))
    doc.build(f)
    return name


def _sig(name: str) -> str:
    return hmac.new(SESSION_SECRET.encode() + b"reports", name.encode(), hashlib.sha256).hexdigest()[:20]


def link(name: str) -> str:
    """The in-app viewer page (with a Back button) - what notifications and the list open."""
    return f"/reports/view/{name}?k={_sig(name)}"


def pdf_link(name: str) -> str:
    return f"/reports/{name}?k={_sig(name)}"


def check_link(name: str, k: str) -> bool:
    return hmac.compare_digest(_sig(name), k or "")


def page_images(name: str) -> list:
    """Each page as a PNG (made once, kept next to the PDF) - iPhones show these properly inside the app."""
    import pypdfium2 as pdfium
    base = os.path.join(REPORTS, name[:-4])
    out = []
    pdf = pdfium.PdfDocument(os.path.join(REPORTS, name))
    for i in range(len(pdf)):
        png = f"{base}-p{i + 1}.png"
        if not os.path.exists(png):
            pdf[i].render(scale=2).to_pil().save(png, optimize=True)
        out.append(os.path.basename(png))
    return out


def listing() -> list:
    if not os.path.isdir(REPORTS):
        return []
    out = []
    for n in sorted(os.listdir(REPORTS), reverse=True):
        if n.endswith(".pdf"):
            kind, d = n[:-4].split("-", 1)
            out.append({"name": n, "kind": kind, "date": d, "url": link(n)})
    return out[:60]


# ---------- schedule ----------
def weekly(force: bool = False):
    from . import notify
    today = date.today()
    mon = today - timedelta(days=today.weekday() + 7)          # last week's Monday
    s = int(datetime.combine(mon, datetime.min.time()).timestamp())
    e = s + 7 * 86400
    key = f"pdf_weekly_{mon}"
    if db.get_state(key) and not force:
        return None
    name = build("weekly", s, e, s - 7 * 86400, s, f"week of {mon:%d %b}", "the week before")
    db.set_state(key, True)
    notify.send("weekly", f"Your weekly report - week of {mon:%d %b}", "Tap to open the PDF.", url=link(name))
    return name


def monthly(force: bool = False):
    from . import notify
    today = date.today()
    first = today.replace(day=1)
    last_m = (first - timedelta(days=1)).replace(day=1)
    prev_m = (last_m - timedelta(days=1)).replace(day=1)
    key = f"pdf_monthly_{last_m:%Y-%m}"
    if db.get_state(key) and not force:
        return None
    ts = lambda d: int(datetime.combine(d, datetime.min.time()).timestamp())
    name = build("monthly", ts(last_m), ts(first), ts(prev_m), ts(last_m), last_m.strftime("%B %Y"), prev_m.strftime("%B"))
    db.set_state(key, True)
    notify.send("monthly", f"Your {last_m:%B} energy report", "Tap to open the PDF.", url=link(name))
    return name
