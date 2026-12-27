from pathlib import Path

import pytest
from app import main, reports
from fastapi.testclient import TestClient

KEY = "test-key-test-key-test-key-test-key"
HEAD = {"x-analytics-key": KEY}
client = TestClient(main.app, raise_server_exceptions=False)
T = "2026-12-01T{}:00+05:30"


@pytest.fixture(autouse=True)
def key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ANALYTICS_KEY", KEY)


def ask(name: str, body: dict, headers: dict = HEAD):
    return client.post(f"/v1/reports/{name}", json=body, headers=headers)


def test_every_report_needs_the_key(monkeypatch: pytest.MonkeyPatch) -> None:
    paths = [r.path for r in main.app.routes if r.path.startswith("/v1/")]
    assert len(paths) == 5
    for path in paths:
        url = path.replace("{kind}", "labs")
        assert client.post(url, json={}).status_code == 401
        assert client.post(url, json={}, headers={"x-analytics-key": "wrong"}).status_code == 401
    monkeypatch.setenv("ANALYTICS_KEY", "")
    assert ask("wait-times", {"visits": []}, {"x-analytics-key": ""}).status_code == 503
    assert client.get("/ready").status_code == 503
    assert client.get("/health").status_code == 200


def test_utilization() -> None:
    def booking(a: str, b: str, status: str) -> dict:
        return {"startsAt": T.format(a), "endsAt": T.format(b), "status": status}
    body = {"firstDay": "2026-12-01", "lastDay": "2026-12-01", "timeZone": "Asia/Kolkata", "doctors": [
        {"name": "Dr A", "hours": [{"weekday": 2, "starts": "09:00", "ends": "17:00"}], "leave": [{"startsAt": T.format("13:00"), "endsAt": T.format("17:00")}],
         "appointments": [booking("09:00", "10:00", "completed"), booking("10:00", "10:30", "no_show"), booking("11:00", "12:00", "cancelled"), booking("08:30", "09:00", "completed")]},
        {"name": "Dr B", "hours": [], "leave": [], "appointments": []}]}
    data = ask("utilization", body).json()
    assert data["doctors"][0] == {"name": "Dr A", "availableMinutes": 240, "usedMinutes": 60, "noShowMinutes": 30, "usedPercent": 25.0}
    assert data["doctors"][1]["usedPercent"] is None  # no hours is not the same as 0 %
    assert data["noShowPercent"] == 33.3
    assert ask("utilization", {**body, "lastDay": "2027-12-01"}).status_code == 422
    assert ask("utilization", {**body, "timeZone": "Mars/Base"}).status_code == 422


def test_waits_leave_out_impossible_rows_and_say_so() -> None:
    v = lambda a, b: {"group": "Dr A", "checkedInAt": a and T.format(a), "seenAt": b and T.format(b)}  # noqa: E731
    data = ask("wait-times", {"visits": [v("09:00", "09:10"), v("09:00", "09:30"), v(None, "09:30"), v("10:00", "09:00")]}).json()
    assert data["minutes"]["median"] == 20
    assert data["dataQuality"] == {"received": 4, "used": 2, "excluded": {"seen_before_check_in": 1, "time_missing": 1}}
    assert ask("wait-times", {"visits": []}).json()["minutes"] is None


def test_lab_turnaround() -> None:
    o = lambda c, r: {"test": "Glucose", "orderedAt": T.format("09:00"), "collectedAt": c and T.format(c), "resultedAt": r and T.format(r)}  # noqa: E731
    data = ask("lab-turnaround", {"orders": [o("10:00", "12:00"), o("10:00", None), o("08:00", "12:00")]}).json()
    assert (data["hours"]["median"], data["waiting"], data["collectionHours"]["count"]) == (3, 1, 2)
    assert data["dataQuality"]["excluded"] == {"times_out_of_order": 1}


def test_population_hides_small_groups() -> None:
    people = [{"age": 40, "sex": "female"}] * 12 + [{"age": 70, "sex": "male"}] * 2 + [{"age": 20, "sex": "male"}] * 6 + [{"age": 200, "sex": "male"}]
    data = ask("population", {"people": people}).json()
    ages = {c["name"]: c["count"] for c in data["ages"]}
    assert (data["total"], ages["35 to 49"], ages["18 to 34"], ages["65 and over"], ages["0 to 17"]) == (20, 12, None, None, 0)
    few = ask("population", {"people": people[:3]}).json()
    assert few["total"] is None and "3" not in str({**few, "smallestGroup": 0, "ages": [c["count"] for c in few["ages"]]})


def test_unknown_fields_are_refused_and_values_are_not_repeated() -> None:
    answer = ask("population", {"people": [{"age": 4, "sex": "secret-value", "name": "x"}]})
    assert answer.status_code == 422
    assert "secret-value" not in answer.text
    assert "people.0.name" in answer.text
    assert client.post("/v1/reports/population", content=b"{bad", headers=HEAD).status_code == 422


def test_large_requests_are_stopped() -> None:
    def parts():
        for _ in range(13):
            yield b"x" * 1024 * 1024
    assert client.post("/v1/files/labs/check", content=parts(), headers=HEAD).status_code == 413


def test_a_crash_gives_a_safe_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(reports, "waits", lambda _: 1 / 0)
    answer = ask("wait-times", {"visits": []})
    assert answer.status_code == 500
    assert "division" not in answer.text and "Traceback" not in answer.text


def test_file_check() -> None:
    data = (Path(__file__).parent.parent / "samples" / "lab_results.csv").read_bytes()
    found = client.post("/v1/files/labs/check", content=data, headers=HEAD).json()
    assert (found["dataQuality"]["used"], found["issuesShown"], found["issues"][0]) == (60, 14, {"row": 62, "column": "value", "reason": "missing_value"})
    wrong = client.post("/v1/files/appointments/check", content=data, headers=HEAD)
    assert wrong.status_code == 422 and "Missing columns" in wrong.text
    assert client.post("/v1/files/other/check", content=data, headers=HEAD).status_code == 422


def test_the_key_can_come_from_a_file(tmp_path, monkeypatch):
    from app.main import settings_key
    (tmp_path / "key").write_text("f" * 40 + "\n")
    monkeypatch.setenv("ANALYTICS_KEY_FILE", str(tmp_path / "key"))
    assert settings_key() == "f" * 40
