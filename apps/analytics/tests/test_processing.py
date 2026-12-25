import csv
import json
from pathlib import Path

import pytest

from app.processing.__main__ import main
from app.processing.catalogue import load_catalogue
from app.processing.pipeline import APPOINTMENT_COLUMNS, LAB_COLUMNS, check_appointments, check_labs
from app.processing.reader import FileProblem
from app.processing.samples import to_csv, with_mistakes

SAMPLES = Path(__file__).parent.parent / "samples"
CATALOGUE = load_catalogue()
GOOD = dict(zip(LAB_COLUMNS, ["L1", "SYN-1", "GLU", "92", "mg/dL", "70", "100", "2026-12-01T10:00:00+05:30", "2026-12-01T13:00:00+05:30"]))


def lab(**changes: str):
    return check_labs(to_csv(LAB_COLUMNS, [list({**GOOD, **changes}.values())]).encode(), CATALOGUE)


def test_samples_give_the_expected_output(tmp_path: Path) -> None:
    code = main(["--labs", str(SAMPLES / "lab_results.csv"), "--appointments", str(SAMPLES / "appointments.csv"), "--out", str(tmp_path)])
    assert code == 0
    for name in ("report.json", "rejected.csv"):
        assert (tmp_path / name).read_text("utf-8") == (SAMPLES / "expected" / name).read_text("utf-8")
    assert not list(tmp_path.glob("*.part"))


def test_samples_can_be_created_again() -> None:
    assert with_mistakes() == tuple((SAMPLES / n).read_text("utf-8") for n in ("lab_results.csv", "appointments.csv"))


def test_units_are_converted() -> None:
    row = lab(value="5.5", unit="MMOL/L").rows[0]
    assert (str(row.value), row.unit, row.converted, row.hours) == ("99.088", "mg/dL", True, 3)
    assert lab(test_code="CRE", value="88.4", unit="µmol/L").rows[0].value == pytest.approx(1, abs=0.001)


@pytest.mark.parametrize(("changes", "reason"), [
    ({"value": ""}, "missing_value"), ({"value": "Infinity"}, "not_a_number"), ({"value": "1,5"}, "not_a_number"),
    ({"unit": "g/L"}, "unit_not_allowed_for_test"), ({"value": "92000"}, "value_not_possible"), ({"value": "-5"}, "value_not_possible"),
    ({"test_code": "GLUX"}, "unknown_test"), ({"reference_low": "101"}, "reference_low_above_high"),
    ({"ordered_at": "2026-12-01T10:00:00"}, "time_zone_missing"), ({"resulted_at": "2026-11-01T00:00:00Z"}, "result_before_order"),
    ({"ordered_at": "0001-01-01T00:00:00+14:00"}, "not_a_date"), ({"patient_ref": ""}, "missing_value"), ({"unit": "x" * 1001}, "text_too_long"),
])
def test_bad_rows_are_rejected_with_a_reason(changes: dict[str, str], reason: str) -> None:
    result = lab(**changes)
    assert not result.rows
    assert [r.reason for r in result.rejected] == [reason]


def test_a_bad_row_does_not_stop_the_good_ones() -> None:
    rows = [list(GOOD.values()), ["L2", "secret-name", "GLU", "secret-value"], ["L3", *list(GOOD.values())[1:]]]
    result = check_labs(to_csv(LAB_COLUMNS, rows).encode(), CATALOGUE)
    assert (len(result.rows), result.rejected[0].row) == (2, 3)
    assert "secret" not in repr(result.rejected)


@pytest.mark.parametrize(("data", "message"), [
    (b"", "empty"), (b"  \n", "empty"), (b"\xff\xfe\x00", "UTF-8"), (b"a\0b", "not a text file"), (b"result_id,value\n1,2\n", "Missing columns"),
    ((",".join((*LAB_COLUMNS, "unit")) + "\n").encode(), "appears twice"),
    ((",".join(LAB_COLUMNS) + '\n"broken,1\n').encode(), "quotes are broken"),
])
def test_unusable_files(data: bytes, message: str) -> None:
    with pytest.raises(FileProblem, match=message):
        check_labs(data, CATALOGUE)


def test_excel_files_with_a_mark_and_windows_lines_work() -> None:
    text = to_csv(LAB_COLUMNS, [list(GOOD.values())]).replace("\n", "\r\n")
    assert len(check_labs(b"\xef\xbb\xbf" + text.encode(), CATALOGUE).rows) == 1


def test_a_header_without_rows_is_an_empty_report() -> None:
    assert check_appointments((",".join(APPOINTMENT_COLUMNS) + "\n").encode()).quality.received == 0


def test_one_bad_file_does_not_stop_the_other(tmp_path: Path) -> None:
    bad = tmp_path / "bad.csv"
    bad.write_bytes(b"")
    code = main(["--labs", str(bad), "--appointments", str(SAMPLES / "appointments.csv"), "--out", str(tmp_path / "out")])
    report = json.loads((tmp_path / "out" / "report.json").read_text())
    assert code == 2
    assert report["labs"] == {"error": "The file is empty"}
    assert report["appointments"]["dataQuality"]["used"] == 80
    assert next(csv.reader((tmp_path / "out" / "rejected.csv").open()))[0] == "file"


def test_a_damaged_catalogue_is_refused(tmp_path: Path) -> None:
    broken = tmp_path / "c.json"
    broken.write_text(json.dumps({"version": "x", "tests": [{"code": "A", "name": "A", "unit": "g", "convert": {"g": "2"}, "min": "0", "max": "1"}]}))
    with pytest.raises(ValueError, match="factor 1"):
        load_catalogue(broken)
