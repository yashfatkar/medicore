"""What the API may send, and what it gets back. Anything else is refused."""
from datetime import date, time
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel

MAX_ROWS = 50_000
MAX_DAYS = 92


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", alias_generator=to_camel, populate_by_name=True)


def known_zone(name: str) -> str:
    try:
        ZoneInfo(name)
    except Exception:
        raise ValueError("unknown time zone") from None
    return name


Name = Annotated[str, Field(min_length=1, max_length=200)]
Zone = Annotated[str, Field(max_length=60), AfterValidator(known_zone)]


class Hours(Model):
    weekday: Annotated[int, Field(ge=0, le=6)]
    starts: time
    ends: time


class Period(Model):
    starts_at: AwareDatetime
    ends_at: AwareDatetime


class Booking(Period):
    status: Literal["held", "booked", "checked_in", "in_progress", "completed", "cancelled", "no_show"]


class Doctor(Model):
    name: Name
    hours: Annotated[list[Hours], Field(max_length=28)]
    leave: Annotated[list[Period], Field(max_length=500)]
    appointments: Annotated[list[Booking], Field(max_length=MAX_ROWS)]


class UtilizationRequest(Model):
    first_day: date
    last_day: date
    time_zone: Zone
    doctors: Annotated[list[Doctor], Field(max_length=1000)]

    @model_validator(mode="after")
    def sensible_period(self) -> "UtilizationRequest":
        if not 0 <= (self.last_day - self.first_day).days < MAX_DAYS:
            raise ValueError(f"the period must be 1 to {MAX_DAYS} days")
        return self


class Wait(Model):
    group: Name
    checked_in_at: AwareDatetime | None
    seen_at: AwareDatetime | None


class WaitRequest(Model):
    visits: Annotated[list[Wait], Field(max_length=MAX_ROWS)]


class LabItem(Model):
    test: Name
    ordered_at: AwareDatetime
    collected_at: AwareDatetime | None
    resulted_at: AwareDatetime | None


class LabRequest(Model):
    orders: Annotated[list[LabItem], Field(max_length=MAX_ROWS)]


class Person(Model):
    age: int
    sex: Literal["female", "male", "other", "unknown"]


class PopulationRequest(Model):
    people: Annotated[list[Person], Field(max_length=MAX_ROWS)]


class Quality(Model):
    received: int
    used: int
    excluded: dict[str, int]


class Summary(Model):
    count: int
    median: float
    p90: float
    longest: float


class Group(Summary):
    name: str


class DoctorUse(Model):
    name: str
    available_minutes: int
    used_minutes: int
    no_show_minutes: int
    used_percent: float | None


class UtilizationReport(Model):
    doctors: list[DoctorUse]
    available_minutes: int
    used_minutes: int
    used_percent: float | None
    no_show_percent: float | None
    data_quality: Quality


class WaitReport(Model):
    minutes: Summary | None
    groups: list[Group]
    data_quality: Quality


class LabReport(Model):
    hours: Summary | None
    groups: list[Group]
    collection_hours: Summary | None
    waiting: int
    data_quality: Quality


class Cell(Model):
    name: str
    count: int | None
    hidden: bool


class PopulationReport(Model):
    total: int | None
    ages: list[Cell]
    sexes: list[Cell]
    smallest_group: int
    data_quality: Quality


class RowIssue(Model):
    row: int
    column: str
    reason: str


class FileReport(Model):
    data_quality: Quality
    issues: list[RowIssue]
    issues_shown: int
    report: dict
