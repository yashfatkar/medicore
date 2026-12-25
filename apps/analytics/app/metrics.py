"""The calculations. Pure functions: no files, no web, no database.

The file pipeline and the web service both use them, so both give the same numbers.
"""
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

SMALL_GROUP = 5  # groups with fewer people are hidden

Span = tuple[datetime, datetime]


@dataclass
class Quality:
    """How many rows were used, and why the others were left out."""
    received: int = 0
    used: int = 0
    excluded: Counter[str] = field(default_factory=Counter)

    def as_dict(self) -> dict:
        return {"received": self.received, "used": self.used, "excluded": dict(sorted(self.excluded.items()))}


def percentile(ordered: Sequence[float], share: float) -> float:
    """Linear interpolation between neighbours, the same as numpy's default."""
    if not ordered:
        raise ValueError("no values")
    place = (len(ordered) - 1) * share
    low = int(place)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (place - low)


def summary(values: Iterable[float]) -> dict | None:
    ordered = sorted(values)
    if not ordered:
        return None
    return {
        "count": len(ordered),
        "median": round(percentile(ordered, 0.5), 1),
        # 9 of 10 were at or below this. More useful than an average, which one bad day can distort.
        "p90": round(percentile(ordered, 0.9), 1),
        "longest": round(ordered[-1], 1),
    }


def minutes(span: Span) -> float:
    return (span[1] - span[0]).total_seconds() / 60


def merge(spans: Iterable[Span]) -> list[Span]:
    out: list[Span] = []
    for start, end in sorted(s for s in spans if s[1] > s[0]):
        if out and start <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], end))
        else:
            out.append((start, end))
    return out


def overlap(a: Sequence[Span], b: Sequence[Span]) -> float:
    """Shared minutes of two merged lists. Walks both once."""
    total, i, j = 0.0, 0, 0
    while i < len(a) and j < len(b):
        start, end = max(a[i][0], b[j][0]), min(a[i][1], b[j][1])
        if end > start:
            total += minutes((start, end))
        if a[i][1] <= b[j][1]:
            i += 1
        else:
            j += 1
    return total


def working_spans(hours: Iterable[tuple[int, time, time]], first: date, last: date, zone: ZoneInfo) -> list[Span]:
    """Turns weekly local hours (0 = Sunday) into exact moments. Correct when clocks change."""
    by_day = defaultdict(list)
    for weekday, start, end in hours:
        by_day[weekday].append((start, end))
    spans, day = [], first
    while day <= last:
        for start, end in by_day[(day.weekday() + 1) % 7]:
            spans.append(tuple(datetime.combine(day, t, zone).astimezone(timezone.utc) for t in (start, end)))
        day += timedelta(days=1)
    return merge(spans)


def grouped(pairs: Iterable[tuple[str, float]]) -> list[dict]:
    groups: dict[str, list[float]] = defaultdict(list)
    for name, value in pairs:
        groups[name].append(value)
    return [{"name": name, **(summary(values) or {})} for name, values in sorted(groups.items())]


def hide_small(counts: dict[str, int]) -> list[dict]:
    """Hides groups that are so small that a person could be recognised.

    If only one group were hidden, the total would give it away, so the next smallest is hidden too.
    """
    hidden = {k for k, n in counts.items() if 0 < n < SMALL_GROUP}
    if len(hidden) == 1:
        others = [k for k, n in counts.items() if n > 0 and k not in hidden]
        if others:
            hidden.add(min(others, key=lambda k: (counts[k], k)))
    return [{"name": k, "count": None if k in hidden else n, "hidden": k in hidden} for k, n in counts.items()]
