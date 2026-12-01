"""The week ahead: what the heating plan would be from what's been learned, and why.

For each day, every 30-minute slot gets a "warm" or "low" decision:
  • someone usually home then?      - from the 5-minute readings on the same weekday (or weekdays/weekends)
  • kids usually up by then?         - from the Fire Stick / tablets / lights each morning
  • asleep?                          - 22:30 until the morning (kept low unless people prefer otherwise)
  • how warm                         - each person's learned comfort for that part of the day, together = compromise
Then the warm blocks are adjusted with the flat's learned heat-up / heat-loss:
  • start early by the time it takes to warm up at the forecast outdoor temperature (Early-On)
  • end early by how long the flat stays within ½° with the heating off (coasting)
It's shown next to the current Hive schedule. Nothing is sent to Hive from here - this is the preview that
phase 3 will run once the learning phase is done.
"""
import json
import time
from collections import defaultdict
from datetime import datetime, timedelta

import requests

from . import db
from .config import LAT, LON, PEOPLE

LOW = 16.0                 # setback when out or asleep
BED = 22.5                 # 22:30
SLOT = 30                  # minutes
_wx = {"ts": 0, "temps": {}}


def log_forecast():
    """Every 6 hours, keep what the forecast said for the next 48 hours - so the control can learn how far
    to trust the forecast when deciding to start heating early."""
    if time.time() - db.get_state("forecast_logged", 0) < 6 * 3600:
        return
    temps = _forecast()
    if not temps:
        return
    made = int(time.time())
    with db._lock:
        db._conn.execute("CREATE TABLE IF NOT EXISTS forecasts (made INTEGER, for_ts INTEGER, temp REAL)")
        rows = []
        for k, v in temps.items():
            t = datetime.strptime(k, "%Y-%m-%dT%H:%M").timestamp()
            if made < t <= made + 48 * 3600:
                rows.append((made, int(t), v))
        db._conn.executemany("INSERT INTO forecasts VALUES (?,?,?)", rows)
        db._conn.execute("DELETE FROM forecasts WHERE made < ?", (made - 120 * 86400,))
        db._conn.commit()
    db.set_state("forecast_logged", made)


def forecast_accuracy() -> dict | None:
    """How far off the forecast was, 12-24 h ahead (mean absolute error, °C) - from logged forecasts vs actual."""
    with db._lock:
        try:
            rows = db._conn.execute("SELECT f.temp, f.for_ts FROM forecasts f WHERE f.for_ts - f.made BETWEEN 43200 AND 86400 "
                                    "AND f.for_ts < ?", (time.time(),)).fetchall()
        except Exception:
            return None
        errs = []
        for temp, ts in rows:
            r = db._conn.execute("SELECT AVG(outdoor_temp) FROM readings WHERE ts BETWEEN ? AND ?", (ts - 900, ts + 900)).fetchone()[0]
            if r is not None:
                errs.append(abs(temp - r))
    return {"mae": round(sum(errs) / len(errs), 1), "n": len(errs)} if len(errs) >= 12 else None


def _forecast() -> dict:
    """{ 'YYYY-MM-DDTHH:00': °C } for the next 7 days (Met Office UKV where available)."""
    if time.time() - _wx["ts"] < 3600 and _wx["temps"]:
        return _wx["temps"]
    for model in ("ukmo_seamless", None):
        try:
            params = {"latitude": LAT, "longitude": LON, "hourly": "temperature_2m", "forecast_days": 7, "timezone": "Europe/London"}
            if model:
                params["models"] = model
            j = requests.get("https://api.open-meteo.com/v1/forecast", params=params, timeout=10).json()
            h = j["hourly"]
            temps = {t: v for t, v in zip(h["time"], h["temperature_2m"]) if v is not None}
            if temps:
                _wx.update(ts=time.time(), temps=temps)
                return temps
        except Exception:
            continue
    return _wx["temps"]


def _slot(d: datetime) -> int:
    return (d.hour * 60 + d.minute) // SLOT


def _occupancy() -> dict:
    """Per weekday and half hour, from the last 4 weeks, only the SAME weekday counts:
       (weekday, slot) -> {"days": set(dates), "n": samples, "Billy": hits, "Katie": hits, "both": hits, "empty": hits,
                           "kids": hits, "kids_n": samples}"""
    from .routine import _presence_events
    from .daytypes import excluded_set
    skip = excluded_set()
    since = time.time() - 28 * 86400
    acc = defaultdict(lambda: defaultdict(int))
    days = defaultdict(set)
    # Each person: replay their arrive/leave events (only from their first event - before that we don't know)
    ev = _presence_events(since - 86400)
    now = time.time()
    for person in PEOPLE:
        mine = [(ts, home) for ts, pp, home in ev if pp == person]
        if not mine:
            continue
        i, state = 0, mine[0][1]
        t = mine[0][0]
        while t < now:
            while i < len(mine) and mine[i][0] <= t:
                state = mine[i][1]
                i += 1
            d = datetime.fromtimestamp(t)
            if t >= since and d.date().isoformat() not in skip:
                k = (d.weekday(), _slot(d))
                acc[k][person + "_n"] += 1
                acc[k][person] += int(state)
            t += 300
    # Whole household: from the 5-minute readings
    with db._lock:
        rows = db._conn.execute("SELECT ts, people_home, kids_lights_on, hold, extra FROM readings WHERE ts>=?", (since,)).fetchall()
    for ts, ph, other, hold, extra in rows:
        d = datetime.fromtimestamp(ts)
        if d.date().isoformat() in skip:
            continue
        k = (d.weekday(), _slot(d))
        a = acc[k]
        days[k].add(d.date())
        a["n"] += 1
        a["both"] += int((ph or 0) >= len(PEOPLE))
        a["empty"] += int(not ph and not other and not hold)
        try:
            e = json.loads(extra) if extra else {}
        except ValueError:
            e = {}
        if "kids_active" in e and not ph:
            e["kids_active"], e["kids_why"] = False, None     # nobody's phone home → kids not in (fixes older readings)
        if "kids_active" in e:
            a["kids_n"] += 1
            a["kids"] += int(bool(e["kids_active"]))
            if e.get("kids_why"):
                a["why:" + e["kids_why"]] += 1
    return {"acc": acc, "days": days}


def _pct(a: dict, key: str, n_key: str = "n"):
    n = a.get(n_key, 0)
    return round(100 * a.get(key, 0) / n) if n else None


def _fmt(mins: float) -> str:
    mins = int(round(mins)) % (24 * 60)
    return f"{mins // 60:02d}:{mins % 60:02d}"


def day_plan(day: datetime, occ: dict, temps: dict) -> dict:
    from . import comfort, thermal
    m = thermal.model()
    from . import sleep
    wake = thermal.wake_time(day)
    bed, bed_n = sleep.bedtime(day)
    up, up_n = sleep.getting_up(day)
    first_up = min(x for x in (wake, up) if x is not None) if (wake is not None or up is not None) else None
    sched = [(s, t) for s, t in thermal._schedule_slots(day) if s.date() == day.date()]
    from .daytypes import planned_as
    wd, special = planned_as(day.date())
    plural = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"][wd]
    acc, days = occ["acc"], occ["days"]
    seen_days = set().union(*[days.get((wd, i), set()) for i in range(48)]) if days else set()

    # 1. Each half hour: no data / asleep / warm / low
    slots = []
    for i in range(24 * 60 // SLOT):
        h = i * SLOT / 60
        a = acc.get((wd, i), {})
        asleep = h >= bed or h < (first_up if first_up is not None else 6.5)
        if not a.get("n"):
            state = "nodata"
        elif asleep:
            state = "night"
        else:
            empty = a["empty"] / a["n"]
            state = "warm" if empty < 0.5 else "low"
        slots.append((state, a))

    # 2. Group runs of the same state into blocks and average who was in
    blocks = []
    for i, (state, a) in enumerate(slots):
        if blocks and blocks[-1]["state"] == state:
            blocks[-1]["end"] = (i + 1) * SLOT
            blocks[-1]["_slots"].append(a)
        else:
            blocks.append({"state": state, "start": i * SLOT, "end": (i + 1) * SLOT, "_slots": [a]})

    for b in blocks:
        tot = defaultdict(int)
        for a in b.pop("_slots"):
            for k, v in a.items():
                tot[k] += v
        b["from"], b["to"] = _fmt(b["start"]), _fmt(b["end"])
        b["days"] = len(set().union(*[days.get((wd, i), set()) for i in range(b["start"] // SLOT, b["end"] // SLOT)]))
        who = {p: _pct(tot, p, p + "_n") for p in PEOPLE}
        b["who"] = who
        b["kids"] = _pct(tot, "kids", "kids_n")
        b["kids_why"] = sorted(([k[4:], round(100 * v / tot["kids_n"])] for k, v in tot.items() if k.startswith("why:") and tot.get("kids_n")),
                               key=lambda x: -x[1])[:4]
        b["all_in"], b["empty"] = _pct(tot, "both"), _pct(tot, "empty")
        b["warm"] = b["state"] == "warm"
        b["why"] = []
        if b["state"] == "nodata":
            b["target"] = None
            b["why"].append(f"No data for {plural} at this time yet")
            continue
        if b["state"] == "night":
            b["target"] = LOW
            if b["start"] < 12 * 60:
                b["why"].append("Night – asleep until " + (f"{_fmt(first_up * 60)} (first one up, learned)" if first_up is not None else "06:30 (wake-up still being learned)"))
            else:
                b["why"].append(f"Night – usually asleep by {_fmt(bed * 60)}" + (f" (from {bed_n} nights)" if bed_n >= 3 else " (assumed until it has seen 3 nights)"))
            continue
        if not b["warm"]:
            b["target"] = LOW
            b["why"].append(f"Flat empty {b['empty']}% of the time")
            continue
        # Warm: aim for the comfort of whoever is usually in
        usual = [p for p, v in who.items() if v is not None and v >= 50] or list(PEOPLE)
        c = comfort.for_people(usual, hour=int(b["start"] / 60))
        b["target"] = c["temp"]
        taps = lambda p: c["per_person"][p]["samples"]
        parts = [f"{p} {c['per_person'][p]['temp']}°" + ("" if c["per_person"][p]["confident"] else f" (learning, {taps(p)} so far)") for p in usual]
        b["why"].append(f"Aiming {c['temp']}° – what {' and '.join(usual)} find{'s' if len(usual) == 1 else ''} comfortable "
                        f"this {c['period']}: " + ", ".join(parts))
        if wake is not None and abs(b["start"] / 60 - wake) < 0.6:
            b["why"].append(f"Kids usually up by {_fmt(wake * 60)}")
        key = (day + timedelta(minutes=b["start"])).strftime("%Y-%m-%dT%H:00")
        out = temps.get(key)
        if out is not None and m.get("confident"):
            lead = thermal.heat_minutes(LOW + 1, b["target"], out, m)
            if lead:
                b["preheat_min"] = int(min(lead, 120))
                b["why"].append(f"Starts {b['preheat_min']} min early – takes that long to warm up at {out:.0f}° outside")
            end_key = (day + timedelta(minutes=b["end"])).strftime("%Y-%m-%dT%H:00")
            co = thermal.coast_minutes(b["target"], b["target"] - 0.5, temps.get(end_key, out), m)
            if co:
                b["coast_min"] = int(min(co, 60))
                b["why"].append(f"Goes down {b['coast_min']} min before the end – the flat holds its heat")
        elif not m.get("confident"):
            b["why"].append("Warm-up time still being learned – no early start yet")
        b["heat_from"] = _fmt(b["start"] - b.get("preheat_min", 0))
        b["heat_to"] = _fmt(b["end"] - b.get("coast_min", 0))

    warm_hours = sum((b["end"] - b["start"] + b.get("preheat_min", 0) - b.get("coast_min", 0)) / 60 for b in blocks if b["warm"])
    hive_blocks = []
    for i, (st, t) in enumerate(sched):
        e = sched[i + 1][0] if i + 1 < len(sched) else st.replace(hour=23, minute=59)
        hive_blocks.append({"from": f"{st:%H:%M}", "to": f"{e:%H:%M}", "target": t,
                            "start": st.hour * 60 + st.minute, "end": e.hour * 60 + e.minute})
    hive_hours = sum((b["end"] - b["start"]) / 60 for b in hive_blocks if b["target"] > LOW + 0.5)
    known = sum(b["end"] - b["start"] for b in blocks if b["state"] != "nodata") / 60
    lows = [v for k, v in temps.items() if k.startswith(day.strftime("%Y-%m-%d"))]
    from .daytypes import excluded_set
    skip = excluded_set()
    weekend = wd >= 5
    n_wake = sum(1 for w in db.get_state("wake_log", []) if w["weekend"] == weekend and w["date"] not in skip)
    wake_info = {"time": _fmt(wake * 60) if wake is not None else None, "minutes": int(wake * 60) if wake is not None else 390,
                 "samples": n_wake, "group": "weekends" if weekend else "weekdays", "learned": wake is not None}
    return {"date": day.strftime("%Y-%m-%d"), "label": day.strftime("%a %d"), "plural": plural, "blocks": blocks, "special": special,
            "wake": wake_info,
            "sleep": {"bed": _fmt(bed * 60), "bed_learned": bed_n >= 3, "bed_nights": bed_n,
                      "up": _fmt(up * 60) if up is not None else None, "up_nights": up_n},
            "hive": hive_blocks, "warm_hours": round(warm_hours, 1), "hive_hours": round(hive_hours, 1),
            "days_seen": len(seen_days), "known_hours": round(known, 1), "people": list(PEOPLE),
            "outdoor_min": min(lows) if lows else None, "outdoor_max": max(lows) if lows else None}


def calibration(occ: dict, temps: dict) -> list:
    """What's calibrated, what's still learning, what has no data - for the Plan tab."""
    from . import comfort, thermal
    from .daytypes import excluded_set
    out = []
    add = lambda group, name, status, detail: out.append({"group": group, "name": name, "status": status, "detail": detail})
    names = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"]
    for wd in range(7):
        n = len(set().union(*[occ["days"].get((wd, i), set()) for i in range(48)]))
        add("Who's home", names[wd], "ok" if n >= 3 else "learning" if n else "none",
            f"{n} seen" + ("" if n >= 3 else f" – reliable from 3"))
    for p, e in comfort.estimates().items():
        add("Comfort", p, "ok" if e["confident"] else "learning" if e["samples"] else "none",
            f"{e['samples']} taps/changes" + ("" if e["confident"] else " – reliable from 3"))
    skip = excluded_set()
    log = [w for w in db.get_state("wake_log", []) if w["date"] not in skip]
    for label, we in (("weekdays", False), ("weekends", True)):
        n = sum(1 for w in log if w["weekend"] == we)
        add("Kids up", label, "ok" if n >= 3 else "learning" if n else "none", f"{n} mornings" + ("" if n >= 3 else " – reliable from 3"))
    from . import sleep
    for label, wd in (("weeknights", 2), ("Fri/Sat nights", 4)):
        n = sleep.bedtime(datetime.now() + timedelta(days=(wd - datetime.now().weekday()) % 7))[1]
        add("Bedtime", label, "ok" if n >= 3 else "learning" if n else "none", f"{n} nights (flat going quiet)" + ("" if n >= 3 else " – reliable from 3"))
    m = thermal.model()
    add("Flat", "Warm-up speed", "ok" if (m.get("a") and m.get("heat_runs", 0) >= 5) else "learning" if m.get("heat_runs") else "none",
        f"{m.get('heat_runs', 0)} heating periods – reliable from 5")
    add("Flat", "Heat loss", "ok" if (m.get("k") and m.get("cool_runs", 0) >= 5) else "learning" if m.get("cool_runs") else "none",
        f"{m.get('cool_runs', 0)} cool-down periods – reliable from 5")
    with db._lock:
        last = db._conn.execute("SELECT MAX(ts) FROM energy WHERE kwh>0").fetchone()[0]
    age = (time.time() - last) / 86400 if last else None
    add("Data", "Smart meter", "ok" if age is not None and age < 3 else "learning" if last else "none",
        f"up to {datetime.fromtimestamp(last):%d %b}" if last else "no data")
    fa = forecast_accuracy()
    add("Data", "Weather forecast", "ok" if temps else "none",
        ("Met Office, 7 days" + (f" · typically {fa['mae']}° out a day ahead" if fa else " · accuracy being measured")) if temps else "unavailable")
    return out


# ---------- plan vs your Hive schedule, in hours and £ ----------
def _target_profiles(d: dict) -> tuple:
    """Per-minute target for the app's plan and for the Hive schedule. Where the plan has no data it copies Hive."""
    hive = [None] * 1440
    hb = d["hive"]
    for b in hb:
        for t in range(b["start"], min(1440, b["end"] + (1 if b["end"] >= 1439 else 0))):
            hive[t] = b["target"]
    first = next((v for v in hive if v is not None), LOW)
    lead = hb[-1]["target"] if hb else first        # before today's first slot: yesterday's last one carries on
    for t in range(1440):
        if hive[t] is None:
            hive[t] = lead
        lead = hive[t]
    plan = [LOW] * 1440
    want = [None] * 1440                              # when someone's usually in and should be comfortable
    for b in d["blocks"]:
        if b["state"] == "nodata":
            for t in range(b["start"], b["end"]):
                plan[t] = hive[t]
        elif b["warm"]:
            for t in range(max(0, b["start"] - b.get("preheat_min", 0)), max(0, b["end"] - b.get("coast_min", 0))):
                plan[t] = max(plan[t], b["target"])
            for t in range(b["start"], b["end"]):
                want[t] = b["target"]
    return plan, hive, want


def _simulate(target: list, outdoor: list, m: dict, want: list) -> tuple:
    """Run the learned model of the flat through a day: (boiler-on minutes, minutes too cold while someone's in).
       The day is run twice so it starts from a realistic temperature."""
    T, on_min, cold = 18.0, 0, 0
    for rep in range(2):
        on_min = cold = 0
        for t in range(1440):
            on = T < target[t]
            T += ((m["a"] if on else 0) - m["k"] * (T - outdoor[t])) / 60
            on_min += on
            if want[t] is not None and T < want[t] - 0.5:
                cold += 1
    return on_min, cold


def gas_per_boiler_hour() -> dict:
    """Gas kWh per hour of Hive calling for heat, fitted from real days (meter gas against boiler-on time).
       The part that doesn't depend on heating (hot water, cooking) is the intercept and doesn't count."""
    with db._lock:
        rows = db._conn.execute("SELECT ts, boiler_on FROM readings WHERE ts>=? AND boiler_on IS NOT NULL", (time.time() - 60 * 86400,)).fetchall()
        gas = db._conn.execute("SELECT ts, kwh FROM energy WHERE fuel='gas' AND ts>=?", (time.time() - 61 * 86400,)).fetchall()
    on, n = defaultdict(int), defaultdict(int)
    for ts, b in rows:
        k = datetime.fromtimestamp(ts).date().isoformat()
        n[k] += 1
        on[k] += int(bool(b))
    g, gn = defaultdict(float), defaultdict(int)
    for ts, kwh in gas:
        k = datetime.fromtimestamp(ts).date().isoformat()
        g[k] += kwh
        gn[k] += 1
    today = datetime.now().date().isoformat()
    pts = [(24 * on[k] / n[k], g[k]) for k in n if k != today and n[k] >= 240 and gn.get(k, 0) >= 46 and g[k] > 0]
    if len(pts) >= 7:
        mx, my = sum(x for x, _ in pts) / len(pts), sum(y for _, y in pts) / len(pts)
        den = sum((x - mx) ** 2 for x, _ in pts)
        if den > 1:
            slope = sum((x - mx) * (y - my) for x, y in pts) / den
            if 2 <= slope <= 30:
                return {"kwh": round(slope, 1), "days": len(pts), "fitted": True}
    return {"kwh": 8.0, "days": len(pts), "fitted": False}   # typical combi on a flat until its own figure is fitted


def compare(days: list, temps: dict) -> dict | None:
    from . import thermal
    from .bright import tariff_settings
    m = thermal.model()
    if not (m.get("a") and m.get("k")):
        return None
    rate = gas_per_boiler_hour()
    price = tariff_settings().get("gas_rate") or 7.97
    rows, tot = [], defaultdict(float)
    for d in days:
        if not d["hive"]:
            continue
        day = datetime.fromisoformat(d["date"])
        fallback = d["outdoor_min"] if d["outdoor_min"] is not None else 8.0
        outdoor = []
        for h in range(24):
            v = temps.get((day + timedelta(hours=h)).strftime("%Y-%m-%dT%H:00"), fallback)
            outdoor += [v] * 60
        plan_t, hive_t, want = _target_profiles(d)
        p_on, p_cold = _simulate(plan_t, outdoor, m, want)
        h_on, h_cold = _simulate(hive_t, outdoor, m, want)
        full = d["known_hours"] >= 23
        r = {"date": d["date"], "label": d["label"], "full": full,
             "plan_h": round(p_on / 60, 1), "hive_h": round(h_on / 60, 1),
             "plan_gbp": round(p_on / 60 * rate["kwh"] * price / 100, 2), "hive_gbp": round(h_on / 60 * rate["kwh"] * price / 100, 2),
             "plan_cold_min": p_cold, "hive_cold_min": h_cold}
        r["saved_gbp"] = round(r["hive_gbp"] - r["plan_gbp"], 2)
        d["compare"] = r
        rows.append(r)
        if full:
            for k in ("plan_h", "hive_h", "plan_gbp", "hive_gbp", "plan_cold_min", "hive_cold_min"):
                tot[k] += r[k]
            tot["n"] += 1
    n = int(tot["n"])
    out = {"days": rows, "n_full": n, "kwh_per_hour": rate["kwh"], "rate_fitted": rate["fitted"], "rate_days": rate["days"],
           "gas_rate": price, "model_confident": bool(m.get("confident"))}
    if n:
        out.update({k: round(tot[k], 2 if k.endswith("gbp") else 1) for k in ("plan_h", "hive_h", "plan_gbp", "hive_gbp")})
        out["plan_cold_h"], out["hive_cold_h"] = round(tot["plan_cold_min"] / 60, 1), round(tot["hive_cold_min"] / 60, 1)
        out["saved_gbp"] = round(out["hive_gbp"] - out["plan_gbp"], 2)
        out["saved_week_gbp"] = round(out["saved_gbp"] * 7 / n, 2)
        out["saved_pct"] = round(100 * out["saved_gbp"] / out["hive_gbp"]) if out["hive_gbp"] else 0
    return out


def week() -> dict:
    from . import thermal
    occ, temps = _occupancy(), _forecast()
    today = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    # (each day uses only what was seen on that same weekday)
    days = [day_plan(today + timedelta(days=i), occ, temps) for i in range(7)]
    for d in days:
        d["seen"] = len(set().union(*[occ["days"].get((datetime.fromisoformat(d["date"]).weekday(), i), set()) for i in range(48)]))
    from .daytypes import excluded_set
    skip = excluded_set()
    mornings = [{"date": w["date"], "time": _fmt(w["hour"] * 60), "why": w.get("why", ""), "weekend": w["weekend"],
                 "left_out": w["date"] in skip} for w in db.get_state("wake_log", [])[-10:]][::-1]
    try:
        cmp = compare(days, temps) or {"error": "The flat's warm-up and heat-loss model isn't ready yet"}
    except Exception as e:
        cmp = {"error": f"Couldn't work it out ({type(e).__name__}: {e})"}
    return {"days": days, "compare": cmp, "mornings": mornings, "calibration": calibration(occ, temps), "learning_days": round(thermal.learning_days(), 1), "learning_target": thermal.LEARNING_DAYS,
            "model_confident": bool(thermal.model().get("confident")), "low": LOW,
            "active": thermal.learning_done(), "recent": __import__("app.daytypes", fromlist=["x"]).recent()}
