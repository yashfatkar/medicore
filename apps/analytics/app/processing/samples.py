"""Creates invented CSV files. The same seed always gives the same files.

python -m app.processing.samples --out samples
"""
import argparse
import csv
import io
import random
from datetime import datetime, timedelta, timezone
from pathlib import Path

from app.processing.pipeline import APPOINTMENT_COLUMNS, LAB_COLUMNS

START = datetime(2026, 11, 2, 3, 30, tzinfo=timezone.utc)
TESTS = {"GLU": ("mg/dL", 70, 140, "70", "100"), "HGB": ("g/dL", 11, 17, "12", "16"), "CRE": ("mg/dL", 0.6, 1.4, "0.7", "1.3"), "K": ("mmol/L", 3.4, 5.4, "3.5", "5.1")}


def lab_rows(count: int, seed: int) -> list[list[str]]:
    r, out = random.Random(seed), []
    for n in range(count):
        code = r.choice(list(TESTS))
        unit, low, high, ref_low, ref_high = TESTS[code]
        value = r.uniform(low, high)
        if code == "GLU" and n % 9 == 0:
            unit, value, ref_low, ref_high = "mmol/L", value / 18.016, "3.9", "5.6"
        ordered = START + timedelta(minutes=r.randrange(0, 30 * 24 * 60))
        out.append([f"LAB-{n:06}", f"SYN-{r.randrange(200):04}", code, f"{value:.2f}", unit, ref_low, ref_high,
                    ordered.isoformat(), (ordered + timedelta(minutes=r.randrange(45, 1500))).isoformat()])
    return out


def appointment_rows(count: int, seed: int) -> list[list[str]]:
    r, out = random.Random(seed + 1), []
    for n in range(count):
        start = START + timedelta(days=r.randrange(30), minutes=30 * r.randrange(16))
        status = r.choices(["completed", "no_show", "cancelled"], [82, 8, 10])[0]
        arrived = start - timedelta(minutes=r.randrange(0, 20))
        seen = arrived + timedelta(minutes=r.randrange(3, 55))
        done = status == "completed"
        out.append([f"APT-{n:06}", f"SYN-{r.randrange(200):04}", r.choice(["Cardiology", "General Medicine"]), start.isoformat(),
                    arrived.isoformat() if done else "", seen.isoformat() if done else "", status])
    return out


def to_csv(columns: tuple[str, ...], rows: list[list[str]]) -> str:
    text = io.StringIO(newline="")
    csv.writer(text, lineterminator="\n").writerows([columns, *rows])
    return text.getvalue()


def with_mistakes() -> tuple[str, str]:
    """Small files that contain one example of each common mistake."""
    labs = lab_rows(60, 7)
    good = labs[1]
    change = lambda n, **k: [k.get(c, v) for c, v in zip(LAB_COLUMNS, [f"BAD-{n:02}", *good[1:]])]  # noqa: E731
    labs += [
        change(1, value=""), change(2, value="high"), change(3, value="NaN"), change(4, test_code="XYZ"),
        change(5, unit="kg"), change(6, unit=""), change(7, test_code="GLU", value="9000", unit="mg/dL"),
        change(8, reference_low="9", reference_high="2"), change(9, ordered_at="2026-13-45"),
        change(10, resulted_at="2026-11-05T10:00:00"), change(11, resulted_at="2020-01-01T00:00:00+00:00"),
        good, [good[0], *good[1:3], "1.00", *good[4:]], change(12)[:-1],
    ]
    visits = appointment_rows(80, 7)
    done = next(v for v in visits if v[6] == "completed")
    change = lambda n, **k: [k.get(c, v) for c, v in zip(APPOINTMENT_COLUMNS, [f"BAD-{n:02}", *done[1:]])]  # noqa: E731
    visits += [change(1, status="lost"), change(2, checked_in_at=""), change(3, seen_at="2020-01-01T00:00:00+00:00"), change(4, department=""), change(5, starts_at="tomorrow"), done]
    return to_csv(LAB_COLUMNS, labs), to_csv(APPOINTMENT_COLUMNS, visits)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    for name, text in zip(("lab_results.csv", "appointments.csv"), with_mistakes()):
        (out / name).write_text(text, "utf-8", newline="")
