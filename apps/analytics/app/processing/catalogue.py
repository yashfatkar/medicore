"""Known lab tests, their units and how to convert them."""
import json
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path

DEFAULT = Path(__file__).parent.parent / "reference" / "lab_tests.json"


@dataclass(frozen=True)
class LabTest:
    code: str
    name: str
    unit: str
    convert: dict[str, Decimal]
    min: Decimal
    max: Decimal

    def factor(self, unit: str) -> Decimal | None:
        # "µ" exists as two different characters, and many files write "u".
        wanted = unit.replace("\u00b5", "u").replace("\u03bc", "u").casefold()
        return next((f for u, f in self.convert.items() if u.casefold() == wanted), None)


@dataclass(frozen=True)
class Catalogue:
    version: str
    tests: dict[str, LabTest]


def load_catalogue(path: Path = DEFAULT) -> Catalogue:
    """Checks the reference file itself: a wrong factor would silently damage every result."""
    raw = json.loads(path.read_text("utf-8"))
    tests: dict[str, LabTest] = {}
    for t in raw["tests"]:
        test = LabTest(t["code"], t["name"], t["unit"], {u: Decimal(f) for u, f in t["convert"].items()}, Decimal(t["min"]), Decimal(t["max"]))
        if test.code in tests:
            raise ValueError(f"{test.code} is listed twice")
        if test.convert.get(test.unit) != 1:
            raise ValueError(f"{test.code}: the standard unit must have the factor 1")
        if any(f <= 0 for f in test.convert.values()) or not test.min < test.max:
            raise ValueError(f"{test.code}: factors must be above 0 and min must be below max")
        tests[test.code] = test
    return Catalogue(raw["version"], tests)
