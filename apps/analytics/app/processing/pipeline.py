"""Checks lab and appointment files and builds reports from the good rows."""
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from typing import Any

from app.metrics import Quality, grouped, summary
from app.processing.catalogue import Catalogue
from app.processing.reader import Rejected, RowProblem, moment, number, read_rows, required

LAB_COLUMNS = ("result_id", "patient_ref", "test_code", "value", "unit", "reference_low", "reference_high", "ordered_at", "resulted_at")
APPOINTMENT_COLUMNS = ("appointment_id", "patient_ref", "department", "starts_at", "checked_in_at", "seen_at", "status")
STATUSES = {"booked", "checked_in", "in_progress", "completed", "cancelled", "no_show"}


@dataclass
class Checked:
    quality: Quality = field(default_factory=Quality)
    rows: list[Any] = field(default_factory=list)
    rejected: list[Rejected] = field(default_factory=list)


@dataclass(frozen=True)
class LabRow:
    id: str
    test: str
    value: Decimal
    unit: str
    converted: bool
    hours: float


@dataclass(frozen=True)
class AppointmentRow:
    id: str
    department: str
    status: str
    wait: float | None


def check(data: bytes, columns: tuple[str, ...], id_column: str, parse: Callable[[dict[str, str]], Any]) -> Checked:
    out = Checked()
    seen: dict[str, tuple[str, ...]] = {}
    for line, row in read_rows(data, columns):
        out.quality.received += 1
        try:
            if isinstance(row, RowProblem):
                raise row
            key = required(row, id_column)
            content = tuple(row[c] for c in columns)
            if key in seen:
                # The same row twice is harmless. Different content needs a person to look at it.
                raise RowProblem("duplicate" if seen[key] == content else "same_id_different_content", id_column)
            item = parse(row)
            seen[key] = content
            out.rows.append(item)
        except RowProblem as p:
            out.rejected.append(Rejected(line, p.column, p.reason))
            out.quality.excluded[p.reason] += 1
    out.quality.used = len(out.rows)
    return out


def check_labs(data: bytes, catalogue: Catalogue) -> Checked:
    def parse(row: dict[str, str]) -> LabRow:
        required(row, "patient_ref")
        test = catalogue.tests.get(required(row, "test_code").upper())
        if not test:
            raise RowProblem("unknown_test", "test_code")
        raw = number(row, "value")
        factor = test.factor(required(row, "unit"))
        if factor is None:
            raise RowProblem("unit_not_allowed_for_test", "unit")
        value = raw * factor
        if not test.min <= value <= test.max:
            raise RowProblem("value_not_possible", "value")  # usually a wrong unit or a missing decimal point
        low, high = number(row, "reference_low", optional=True), number(row, "reference_high", optional=True)
        if low is not None and high is not None and low > high:
            raise RowProblem("reference_low_above_high", "reference_low")
        ordered, resulted = moment(row, "ordered_at"), moment(row, "resulted_at")
        if resulted < ordered:
            raise RowProblem("result_before_order", "resulted_at")
        return LabRow(row["result_id"], test.code, round(value, 3), test.unit, factor != 1, (resulted - ordered).total_seconds() / 3600)

    return check(data, LAB_COLUMNS, "result_id", parse)


def check_appointments(data: bytes) -> Checked:
    def parse(row: dict[str, str]) -> AppointmentRow:
        required(row, "patient_ref")
        status = required(row, "status").casefold()
        if status not in STATUSES:
            raise RowProblem("unknown_status", "status")
        moment(row, "starts_at")
        arrived: datetime | None = moment(row, "checked_in_at", optional=True)
        seen: datetime | None = moment(row, "seen_at", optional=True)
        if status == "completed" and not (arrived and seen):
            raise RowProblem("missing_value", "seen_at" if arrived else "checked_in_at")
        if arrived and seen and seen < arrived:
            raise RowProblem("seen_before_check_in", "seen_at")
        wait = (seen - arrived).total_seconds() / 60 if arrived and seen else None
        return AppointmentRow(row["appointment_id"], required(row, "department"), status, wait)

    return check(data, APPOINTMENT_COLUMNS, "appointment_id", parse)


def lab_report(c: Checked, catalogue: Catalogue) -> dict:
    return {
        "catalogueVersion": catalogue.version,
        "dataQuality": c.quality.as_dict(),
        "convertedToStandardUnit": sum(r.converted for r in c.rows),
        "turnaroundHours": summary(r.hours for r in c.rows),
        "byTest": grouped((r.test, r.hours) for r in c.rows),
    }


def appointment_report(c: Checked) -> dict:
    status = Counter(r.status for r in c.rows)
    ended = status["completed"] + status["no_show"]
    waits = [(r.department, r.wait) for r in c.rows if r.wait is not None]
    return {
        "dataQuality": c.quality.as_dict(),
        "byStatus": dict(sorted(status.items())),
        "noShowPercent": round(100 * status["no_show"] / ended, 1) if ended else None,
        "waitMinutes": summary(w for _, w in waits),
        "waitByDepartment": grouped(waits),
    }
