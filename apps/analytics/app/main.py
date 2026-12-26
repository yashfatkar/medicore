"""MediCore analytics service.

It stores nothing and never sees names or contact details of patients. The Express API checks who may
ask, sends only the needed columns, and gets totals back. It never produces diagnoses or treatment advice.
"""
import hmac
import json
import logging
import os
import re
import time
import uuid
from pathlib import Path
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app import reports, schemas
from app.processing.catalogue import load_catalogue
from app.processing.pipeline import appointment_report, check_appointments, check_labs, lab_report
from app.processing.reader import FileProblem

log = logging.getLogger("medicore.analytics")
MAX_BODY = 12 * 1024 * 1024
MAX_ISSUES = 200


def settings_key() -> str:
    """Read on each use, so tests can set it. Without a long key the service refuses every report."""
    file = os.environ.get("ANALYTICS_KEY_FILE")
    return Path(file).read_text("utf-8").strip() if file else os.environ.get("ANALYTICS_KEY", "")


def from_api(x_analytics_key: Annotated[str, Header()] = "") -> None:
    key = settings_key()
    if len(key) < 32:
        raise HTTPException(503, "The service is not configured")
    if not hmac.compare_digest(x_analytics_key.encode(), key.encode()):
        raise HTTPException(401, "Not allowed")


app = FastAPI(title="MediCore Analytics", version="0.2.0", description=__doc__)
catalogue = load_catalogue()  # a broken catalogue stops the start, not a report later


def problem(status: int, message: str, details: list | None = None) -> JSONResponse:
    return JSONResponse({"error": {"message": message, **({"details": details} if details else {})}}, status)


class LimitBody:
    """Stops large requests while they arrive, also when the size header is missing or wrong."""

    def __init__(self, inner) -> None:
        self.inner = inner

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            return await self.inner(scope, receive, send)
        chunks, size = [], 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            size += len(message.get("body", b""))
            if size > MAX_BODY:
                return await problem(413, "The request is too large")(scope, receive, send)
            chunks.append(message.get("body", b""))
            if not message.get("more_body"):
                break
        body, sent = b"".join(chunks), False

        async def replay():
            nonlocal sent
            if sent:
                return await receive()
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}

        await self.inner(scope, replay, send)


app.add_middleware(LimitBody)


@app.middleware("http")
async def log_requests(request: Request, call_next):
    given = request.headers.get("x-request-id", "")
    request_id = given if re.fullmatch(r"[\w-]{8,100}", given) else str(uuid.uuid4())
    start = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        log.exception("unhandled error")
        response = problem(500, "The report could not be created")
    response.headers["x-request-id"] = request_id
    if request.url.path != "/health":
        log.warning(json.dumps({"requestId": request_id, "path": request.url.path, "status": response.status_code,
                                "ms": round((time.perf_counter() - start) * 1000)}))
    return response


@app.exception_handler(RequestValidationError)
async def invalid(_: Request, exc: RequestValidationError) -> JSONResponse:
    # Field names and reasons only. The default answer would repeat the values that were sent.
    details = [{"field": ".".join(map(str, e["loc"][1:])), "problem": e["msg"]} for e in exc.errors()[:20]]
    return problem(422, "Some values are missing or invalid", details)


@app.exception_handler(StarletteHTTPException)
async def refused(_: Request, exc: StarletteHTTPException) -> JSONResponse:
    return problem(exc.status_code, str(exc.detail))


class Health(schemas.Model):
    status: str


@app.get("/health")
async def health() -> Health:
    return Health(status="ok")


@app.get("/ready")
async def ready() -> JSONResponse:
    ok = len(settings_key()) >= 32
    return JSONResponse({"status": "ready" if ok else "not_ready", "catalogueVersion": catalogue.version}, 200 if ok else 503)


# Plain "def": FastAPI runs these in worker threads, so a large report does not block the health check.
secured = [Depends(from_api)]


@app.post("/v1/reports/utilization", dependencies=secured)
def utilization(body: schemas.UtilizationRequest) -> schemas.UtilizationReport:
    return schemas.UtilizationReport(**reports.utilization(body))


@app.post("/v1/reports/wait-times", dependencies=secured)
def wait_times(body: schemas.WaitRequest) -> schemas.WaitReport:
    return schemas.WaitReport(**reports.waits(body))


@app.post("/v1/reports/lab-turnaround", dependencies=secured)
def lab_turnaround(body: schemas.LabRequest) -> schemas.LabReport:
    return schemas.LabReport(**reports.labs(body))


@app.post("/v1/reports/population", dependencies=secured)
def population(body: schemas.PopulationRequest) -> schemas.PopulationReport:
    return schemas.PopulationReport(**reports.population(body))


@app.post("/v1/files/{kind}/check", dependencies=secured)
async def check_file(kind: Literal["labs", "appointments"], request: Request) -> schemas.FileReport:
    """Checks a CSV file and reports problems. Nothing is stored."""
    data = await request.body()

    def work() -> schemas.FileReport:
        checked = check_labs(data, catalogue) if kind == "labs" else check_appointments(data)
        report = lab_report(checked, catalogue) if kind == "labs" else appointment_report(checked)
        issues = [schemas.RowIssue(row=r.row, column=r.column, reason=r.reason) for r in checked.rejected[:MAX_ISSUES]]
        quality = report.pop("dataQuality")
        return schemas.FileReport(data_quality=quality, issues=issues, issues_shown=len(issues), report=report)

    try:
        return await run_in_threadpool(work)
    except FileProblem as p:
        raise HTTPException(422, str(p)) from None
