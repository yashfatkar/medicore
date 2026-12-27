"""python -m app.processing --labs FILE --appointments FILE --out FOLDER"""
import argparse
import csv
import io
import json
import os
import sys
from pathlib import Path

from app.processing.catalogue import load_catalogue
from app.processing.pipeline import appointment_report, check_appointments, check_labs, lab_report
from app.processing.reader import FileProblem


def write_safely(path: Path, text: str) -> None:
    """Writes beside the target and then swaps, so a crash never leaves half a file."""
    temporary = path.with_name(path.name + ".part")
    temporary.write_text(text, "utf-8", newline="")
    os.replace(temporary, path)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="app.processing", description="Check lab and appointment files and create reports.")
    parser.add_argument("--labs", type=Path)
    parser.add_argument("--appointments", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    if not (args.labs or args.appointments):
        parser.error("give --labs, --appointments or both")

    catalogue = load_catalogue()
    report, rejected, failed = {}, [], False
    jobs = [("labs", args.labs, lambda d: check_labs(d, catalogue), lambda c: lab_report(c, catalogue)),
            ("appointments", args.appointments, check_appointments, appointment_report)]
    for name, path, check, build in jobs:
        if not path:
            continue
        try:
            checked = check(path.read_bytes())
        except (FileProblem, OSError) as problem:
            # One bad file does not stop the other one.
            message = str(problem) if isinstance(problem, FileProblem) else "The file cannot be opened"
            print(f"{name}: {message}", file=sys.stderr)
            report[name] = {"error": message}
            failed = True
            continue
        report[name] = build(checked)
        rejected += [(name, r.row, r.column, r.reason) for r in checked.rejected]
        print(f"{name}: {checked.quality.used} of {checked.quality.received} rows used, {len(checked.rejected)} rejected")
    try:
        args.out.mkdir(parents=True, exist_ok=True)
        write_safely(args.out / "report.json", json.dumps(report, indent=2) + "\n")
        buffer = io.StringIO(newline="")
        csv.writer(buffer, lineterminator="\n").writerows([("file", "row", "column", "reason"), *rejected])
        write_safely(args.out / "rejected.csv", buffer.getvalue())
    except OSError:
        print("The output folder cannot be written", file=sys.stderr)
        return 2
    return 2 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
