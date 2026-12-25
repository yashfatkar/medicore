"""The planner of the test mode. Simple rules instead of a model: free, offline and always the same.

It gets the same input as a real model (messages, tools, results) and returns the same kind of step.
It understands common English sentences only.
"""
import re
from datetime import date, timedelta
from typing import Any

DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]
MONTH = "|".join(f"{m}|{m[:3]}" for m in MONTHS)
ACTIONS = (("join_waiting_list", r"\bwait(ing)?.?list\b"), ("cancel_appointment", r"\bcancel|\bcall off\b"),
           ("move_appointment", r"\b(re-?schedul\w*|postpone|move|shift|change)\b"),
           ("book_appointment", r"\b(book|make|arrange|schedule|need|want|get|see|new)\b.*\b(appointment|doctor|dr|visit|slot|check-?up|see)\b|\bsee (a |the )?(doctor|dr)\b|\bbook\b"))


def action(text: str) -> str | None:
    return next((name for name, pattern in ACTIONS if re.search(pattern, text)), None)


def period(text: str, today: date) -> tuple[date, int] | None:
    """The first day and the number of days that a message names."""
    if m := re.search(r"\b(\d{4})-(\d\d)-(\d\d)\b", text):
        try:
            return date(*map(int, m.groups())), 1
        except ValueError:
            return None
    if m := re.search(rf"\b(\d{{1,2}})(?:st|nd|rd|th)? (?:of )?({MONTH})\b|\b({MONTH}) (\d{{1,2}})\b", text):
        month = next(i for i, name in enumerate(MONTHS, 1) if name.startswith((m[2] or m[3])[:3]))
        try:
            day = date(today.year, month, int(m[1] or m[4]))
            return (day if day >= today else day.replace(year=today.year + 1)), 1
        except ValueError:
            return None
    if "day after tomorrow" in text:
        return today + timedelta(2), 1
    if "tomorrow" in text:
        return today + timedelta(1), 1
    if re.search(r"\btoday\b", text):
        return today, 1
    for i, name in enumerate(DAYS):
        if re.search(rf"\b{name}\b", text):
            return today + timedelta((i - today.weekday() - 1) % 7 + 1), 1
    if "next week" in text:
        return today + timedelta(7 - today.weekday()), 7
    if "this week" in text:
        return today, 7 - today.weekday()
    return None


def clock(text: str) -> str | None:
    m = re.search(r"\b(\d{1,2}):(\d\d)\s*(am|pm)?|\b(\d{1,2})\s*(am|pm)\b|\bat (\d{1,2})\b(?!:)", text)
    if not m:
        return None
    hour, minute, half = int(m[1] or m[4] or m[6]), int(m[2] or 0), m[3] or m[5]
    hour = hour % 12 + (12 if half == "pm" else 0) if half else hour + 12 if m[6] and hour < 8 else hour
    return f"{hour:02}:{minute:02}" if hour < 24 and minute < 60 else None


def names(item: dict[str, Any], others: list[dict[str, Any]]) -> set[str]:
    """Words that belong to this doctor and to nobody else in the list."""
    def of(x: dict[str, Any]) -> set[str]:
        return {w for w in re.findall(r"[^\W\d_]{3,}", f"{x['doctor']} {x.get('department') or ''}".casefold()) if w not in ("medicine", "general")} | (
            {x["department"].casefold()} if x.get("department") else set())
    return of(item) - set().union(*(of(o) for o in others if o["doctor"] != item["doctor"]), set())


def plan(data: dict[str, Any]) -> dict[str, Any]:
    today, history = date.fromisoformat(data["today"]), data["history"]
    said = [m.casefold() for m in data["messages"]]
    allowed = {t["name"] for t in data["tools"]}

    def newest(find):
        return next((x for m in reversed(said) if (x := find(m))), None)

    def stop(reason: str) -> dict[str, Any]:
        return {"next": "stop", "reason": reason}

    def call(tool: str, **args: Any) -> dict[str, Any]:
        return {"next": tool, "args": args} if tool in allowed else stop("not_possible")

    def result(tool: str, args: dict[str, Any] | None = None) -> dict[str, Any] | None:
        return next((h["result"] for h in reversed(history) if h["tool"] == tool and h["result"].get("ok") and (args is None or h["args"] == args)), None)

    def named(letter: str) -> str | None:
        return newest(lambda m: (x := re.fullmatch(rf"\s*({letter}\d+)\s*", m, re.I)) and x[1].upper())

    def matching(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        for m in reversed(said):
            if hits := [x for x in items if any(re.search(rf"\b{re.escape(n)}\b", m) for n in names(x, items))]:
                return hits
        return []

    task = newest(action)
    if not task:
        return stop("need_task")

    source, target = None, newest(lambda m: period(m, today))
    if task in ("cancel_appointment", "move_appointment"):
        listed = result("list_appointments")
        if listed is None:
            return call("list_appointments")
        items = listed["appointments"]
        if not items:
            return stop("no_appointment")
        ref = named("a")
        if not ref:
            first = said[0]
            if task == "cancel_appointment":
                source = target
            elif (cut := first.rfind(" to ")) > 0 and period(first[cut:], today):
                source = period(first[:cut], today)
                target = newest(lambda m: period(m[m.rfind(" to "):] if " to " in m else m, today))
            hits = matching(items) or items
            if source:
                hits = [x for x in hits if source[0] <= date.fromisoformat(x["time"][4:14]) < source[0] + timedelta(source[1])]
            if len(hits) != 1:
                return stop("which_appointment")
            ref = hits[0]["ref"]
        if task == "cancel_appointment":
            return call(task, appointment=ref)
        doctor = next((x["doctorRef"] for x in items if x["ref"] == ref), None)
        if not doctor:
            return stop("which_appointment")
    else:
        listed = result("list_doctors")
        if listed is None:
            return call("list_doctors")
        doctors = listed["doctors"]
        hits = matching(doctors) or (doctors if len(doctors) == 1 else [])
        doctor = named("d") or (hits[0]["ref"] if len(hits) == 1 else None)
        if not doctor:
            return stop("need_doctor")

    start, days = target or (today + timedelta(1), 14)
    if start < today:
        return stop("need_date")
    if task == "join_waiting_list":
        return call(task, doctor=doctor, fromDate=start.isoformat(), toDate=(start + timedelta(days - 1)).isoformat())

    args: dict[str, Any] = {"doctor": doctor, "from": start.isoformat(), "days": min(days, 14)}
    if part := newest(lambda m: "morning" if "morning" in m else "afternoon" if re.search("afternoon|evening", m) else None):
        args["part"] = part
    if at := newest(clock):
        args["at"] = at
    refused = {h["args"].get("time") for h in history if h["tool"] == task and not h["result"].get("ok")}
    for _ in range(4):
        found = result("find_free_times", args)
        if found is None:
            return call("find_free_times", **args)
        if left := [t for t in found["times"] if t["ref"] not in refused]:
            return call(task, time=left[0]["ref"], **({"appointment": ref} if task == "move_appointment" else {}))
        if not found["times"] or days == 1:
            break
        # Every time in this list was declined: look at the days after it.
        last = max(date.fromisoformat(t["time"][4:14]) for t in found["times"]) + timedelta(1)
        args = {**args, "from": last.isoformat()}
    return stop("no_free_time")
