"""python -m app.benchmark [rows]: speed of the pipeline, and a check of its numbers."""
import statistics
import sys
import time

from app.metrics import summary
from app.processing.catalogue import load_catalogue
from app.processing.pipeline import LAB_COLUMNS, check_labs
from app.processing.samples import lab_rows, to_csv


def main() -> int:
    count = int(sys.argv[1]) if len(sys.argv) > 1 else 50_000
    data = to_csv(LAB_COLUMNS, lab_rows(count, 1)).encode()
    start = time.perf_counter()
    checked = check_labs(data, load_catalogue())
    result = summary(r.hours for r in checked.rows)
    seconds = time.perf_counter() - start
    expected = round(statistics.median(r.hours for r in checked.rows), 1)
    correct = checked.quality.used == count and result["median"] == expected
    print(f"{count:,} lab rows ({len(data) / 1e6:.1f} MB) in {seconds:.2f} s, {count / seconds:,.0f} rows per second")
    print(f"Numbers match Python's statistics module: {'yes' if correct else 'NO'}")
    return 0 if correct else 1


if __name__ == "__main__":
    sys.exit(main())
