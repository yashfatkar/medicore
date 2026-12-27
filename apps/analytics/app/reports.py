"""Builds each report from checked input. Operations only: no diagnosis, no treatment advice."""
from zoneinfo import ZoneInfo

from app import metrics as m
from app.schemas import LabRequest, PopulationRequest, UtilizationRequest, WaitRequest

USED = {"checked_in", "in_progress", "completed", "booked"}
BANDS = ((0, 17), (18, 34), (35, 49), (50, 64), (65, 120))


def percent(part: float, whole: float) -> float | None:
    return round(100 * part / whole, 1) if whole else None


def utilization(req: UtilizationRequest) -> dict:
    zone, quality, doctors = ZoneInfo(req.time_zone), m.Quality(), []
    completed = missed = 0
    for d in req.doctors:
        work = m.working_spans(((h.weekday, h.starts, h.ends) for h in d.hours), req.first_day, req.last_day, zone)
        leave = m.merge((x.starts_at, x.ends_at) for x in d.leave)
        used, no_show = [], []
        for a in d.appointments:
            quality.received += 1
            if a.ends_at <= a.starts_at:
                quality.excluded["ends_before_start"] += 1
                continue
            quality.used += 1
            completed += a.status == "completed"
            missed += a.status == "no_show"
            if a.status in USED:
                used.append((a.starts_at, a.ends_at))
            elif a.status == "no_show":
                no_show.append((a.starts_at, a.ends_at))
        available = sum(map(m.minutes, work)) - m.overlap(work, leave)
        # Only time inside working hours counts, so a late appointment cannot give more than 100 %.
        busy = m.overlap(work, m.merge(used))
        doctors.append({"name": d.name, "available_minutes": round(available), "used_minutes": round(busy),
                        "no_show_minutes": round(m.overlap(work, m.merge(no_show))), "used_percent": percent(min(busy, available), available)})
    total, busy = (sum(d[k] for d in doctors) for k in ("available_minutes", "used_minutes"))
    return {"doctors": doctors, "available_minutes": total, "used_minutes": busy, "used_percent": percent(min(busy, total), total),
            "no_show_percent": percent(missed, completed + missed), "data_quality": quality.as_dict()}


def waits(req: WaitRequest) -> dict:
    quality, pairs = m.Quality(received=len(req.visits)), []
    for v in req.visits:
        if v.checked_in_at is None or v.seen_at is None:
            quality.excluded["time_missing"] += 1
        elif v.seen_at < v.checked_in_at:
            quality.excluded["seen_before_check_in"] += 1
        else:
            pairs.append((v.group, m.minutes((v.checked_in_at, v.seen_at))))
    quality.used = len(pairs)
    return {"minutes": m.summary(x for _, x in pairs), "groups": m.grouped(pairs), "data_quality": quality.as_dict()}


def labs(req: LabRequest) -> dict:
    quality, pairs, collection, waiting = m.Quality(received=len(req.orders)), [], [], 0
    for o in req.orders:
        times = [t for t in (o.ordered_at, o.collected_at, o.resulted_at) if t]
        if times != sorted(times):
            quality.excluded["times_out_of_order"] += 1
            continue
        quality.used += 1
        if o.collected_at:
            collection.append(m.minutes((o.ordered_at, o.collected_at)) / 60)
        if o.resulted_at:
            pairs.append((o.test, m.minutes((o.ordered_at, o.resulted_at)) / 60))
        else:
            waiting += 1  # still open: counted, but it has no turnaround yet
    return {"hours": m.summary(x for _, x in pairs), "groups": m.grouped(pairs), "collection_hours": m.summary(collection),
            "waiting": waiting, "data_quality": quality.as_dict()}


def population(req: PopulationRequest) -> dict:
    ages = {f"{a} to {b}" if b < 120 else f"{a} and over": 0 for a, b in BANDS}
    sexes = {"female": 0, "male": 0, "other": 0, "unknown": 0}
    quality = m.Quality(received=len(req.people))
    for p in req.people:
        band = next((i for i, (a, b) in enumerate(BANDS) if a <= p.age <= b), None)
        if band is None:
            quality.excluded["age_not_possible"] += 1
            continue
        quality.used += 1
        ages[list(ages)[band]] += 1
        sexes[p.sex] += 1
    total = quality.used
    result = {"total": total, "ages": m.hide_small(ages), "sexes": m.hide_small(sexes), "smallest_group": m.SMALL_GROUP, "data_quality": quality.as_dict()}
    if 0 < total < m.SMALL_GROUP:
        result["total"] = None
        result["data_quality"] = {"received": 0, "used": 0, "excluded": {}}  # would give the number away
    return result
