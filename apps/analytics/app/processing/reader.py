"""Reads CSV files row by row. Problems with the whole file stop it; problems with a row do not."""
import csv
import io
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation

MAX_BYTES = 20 * 1024 * 1024
MAX_FIELD = 1000


class FileProblem(Exception):
    """The file cannot be used at all. The message is safe to show."""


class RowProblem(Exception):
    def __init__(self, reason: str, column: str = "") -> None:
        super().__init__(reason)
        self.reason, self.column = reason, column


@dataclass(frozen=True)
class Rejected:
    """Says where and why, but never repeats the value: it could be personal data."""
    row: int
    column: str
    reason: str


def read_rows(data: bytes, columns: tuple[str, ...]) -> Iterator[tuple[int, dict[str, str] | RowProblem]]:
    if len(data) > MAX_BYTES:
        raise FileProblem(f"The file is larger than {MAX_BYTES // 1024 // 1024} MB")
    try:
        text = data.decode("utf-8-sig")  # Excel adds an invisible mark at the start
    except UnicodeDecodeError:
        raise FileProblem("The file is not saved as UTF-8 text") from None
    if "\0" in text:
        raise FileProblem("The file is not a text file")
    if not text.strip():
        raise FileProblem("The file is empty")
    csv.field_size_limit(MAX_BYTES)
    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    try:
        header = [h.strip().casefold() for h in next(reader)]
    except csv.Error:
        raise FileProblem("The first line cannot be read as CSV") from None
    if missing := [c for c in columns if c not in header]:
        raise FileProblem(f"Missing columns: {', '.join(missing)}")
    if len(set(header)) != len(header):
        raise FileProblem("A column name appears twice")
    while True:
        try:
            cells = next(reader)
        except StopIteration:
            return
        except csv.Error:
            # After broken quotes the following rows cannot be trusted.
            raise FileProblem(f"The quotes are broken near line {reader.line_num}") from None
        if not any(c.strip() for c in cells):
            continue
        line = reader.line_num
        if len(cells) != len(header):
            yield line, RowProblem("wrong_number_of_columns")
        elif any(len(c) > MAX_FIELD for c in cells):
            yield line, RowProblem("text_too_long")
        else:
            yield line, dict(zip(header, (c.strip() for c in cells)))


def required(row: dict[str, str], column: str) -> str:
    if not row[column]:
        raise RowProblem("missing_value", column)
    return row[column]


def number(row: dict[str, str], column: str, *, optional: bool = False) -> Decimal | None:
    if optional and not row[column]:
        return None
    try:
        value = Decimal(required(row, column))
    except InvalidOperation:
        raise RowProblem("not_a_number", column) from None
    if not value.is_finite():  # "NaN" and "Infinity" are valid Decimals
        raise RowProblem("not_a_number", column)
    return value


def moment(row: dict[str, str], column: str, *, optional: bool = False) -> datetime | None:
    if optional and not row[column]:
        return None
    try:
        value = datetime.fromisoformat(required(row, column))
    except ValueError:
        raise RowProblem("not_a_date", column) from None
    if value.tzinfo is None:
        raise RowProblem("time_zone_missing", column)  # guessing could be hours wrong
    try:
        return value.astimezone(timezone.utc)
    except OverflowError:
        raise RowProblem("not_a_date", column) from None
