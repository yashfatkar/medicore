from datetime import date, datetime, time, timezone
from zoneinfo import ZoneInfo

from app import metrics as m


def at(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, 1, hour, minute, tzinfo=timezone.utc)


def test_percentiles_and_empty() -> None:
    assert m.summary([4, 1, 3, 2]) == {"count": 4, "median": 2.5, "p90": 3.7, "longest": 4}
    assert m.summary([7])["p90"] == 7
    assert m.summary([]) is None


def test_overlap_counts_shared_time_once() -> None:
    work = m.merge([(at(9), at(12)), (at(13), at(17))])
    busy = m.merge([(at(8), at(10)), (at(9, 30), at(11)), (at(16), at(18))])
    assert m.overlap(work, busy) == 180  # 9-11 and 16-17


def test_working_hours_follow_the_clock_change() -> None:
    # New York has no 02:00 to 03:00 on 14 March 2027, so 01:00 to 04:00 is two hours.
    spans = m.working_spans([(0, time(1), time(4))], date(2027, 3, 14), date(2027, 3, 14), ZoneInfo("America/New_York"))
    assert sum(map(m.minutes, spans)) == 120


def test_weekday_zero_is_sunday() -> None:
    spans = m.working_spans([(0, time(9), time(10))], date(2026, 12, 20), date(2026, 12, 26), ZoneInfo("Asia/Kolkata"))
    assert [s[0].isoformat() for s in spans] == ["2026-12-20T03:30:00+00:00"]


def test_small_groups_cannot_be_worked_out_from_the_total() -> None:
    cells = {c["name"]: c for c in m.hide_small({"a": 3, "b": 9, "c": 20, "d": 0})}
    assert cells["a"]["hidden"] and cells["b"]["hidden"]  # b protects a
    assert cells["a"]["count"] is None and cells["c"]["count"] == 20 and cells["d"]["count"] == 0
    assert not any(c["hidden"] for c in m.hide_small({"a": 5, "b": 9}))
