"""MediCore AI service.

It has no database and no internet access of its own. The MediCore API decides who may ask and which passages or
facts are sent. Everything that a model writes is checked against its sources before it leaves this service.
It never gives a diagnosis or treatment advice.
"""
import asyncio
import contextlib
import hmac
import json
import logging
import re
import time
import uuid
from collections.abc import Coroutine
from contextlib import asynccontextmanager
from typing import Annotated, Any

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from ai import schemas, service
from ai.chunking import EmptyDocument, chunk
from ai.prompts import load_prompts
from ai.providers import Provider, ProviderProblem, create_provider
from ai.settings import Settings, get_settings

log = logging.getLogger("medicore.ai")
PROMPTS = load_prompts(drills=get_settings().drills)  # a broken prompt folder stops the start, not an answer later


@asynccontextmanager
async def lifespan(app: FastAPI):
    s = get_settings()
    app.state.provider = create_provider(s)
    app.state.turns = asyncio.Semaphore(s.at_once)
    yield
    await app.state.provider.close()


app = FastAPI(title="MediCore AI", version="0.1.0", description=__doc__, lifespan=lifespan)


def problem(status: int, code: str, message: str, details: list | None = None) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message, **({"details": details} if details else {})}}, status)


def from_api(s: Annotated[Settings, Depends(get_settings)], x_ai_key: Annotated[str, Header()] = "") -> None:
    if len(s.key) < 32:
        raise HTTPException(503, "The service is not configured")
    if not hmac.compare_digest(x_ai_key.encode(), s.key.encode()):
        raise HTTPException(401, "Not allowed")


def get_provider(request: Request) -> Provider:
    return request.app.state.provider


Model = Annotated[Provider, Depends(get_provider)]


async def in_turn[T](request: Request, work: Coroutine[Any, Any, T]) -> T:
    """Limits how many requests use the model at once, and stops the model when the person has left."""
    turns: asyncio.Semaphore = request.app.state.turns
    try:
        await asyncio.wait_for(turns.acquire(), get_settings().wait_seconds or 0.001)
    except TimeoutError:
        work.close()
        raise HTTPException(503, "Other requests are running") from None
    task = asyncio.create_task(work)
    try:
        while not task.done():
            await asyncio.wait({task}, timeout=0.5)
            if not task.done() and await request.is_disconnected():
                raise HTTPException(499, "The request was cancelled")
        return task.result()
    finally:
        if not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        turns.release()


class Plain:
    """Request ids and one log line for each call. Written as plain ASGI, so that cancelling keeps working."""

    def __init__(self, inner) -> None:
        self.inner = inner

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            return await self.inner(scope, receive, send)
        given = dict(scope["headers"]).get(b"x-request-id", b"").decode("latin-1")
        request_id = given if re.fullmatch(r"[\w-]{8,100}", given) else str(uuid.uuid4())
        start, status = time.perf_counter(), 500

        async def tagged(message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                message = {**message, "headers": [*message["headers"], (b"x-request-id", request_id.encode())]}
            await send(message)

        try:
            await self.inner(scope, receive, tagged)
        finally:
            if scope["path"] not in ("/health", "/ready"):
                log.warning(json.dumps({"requestId": request_id, "path": scope["path"], "status": status, "ms": round((time.perf_counter() - start) * 1000)}))


app.add_middleware(Plain)


@app.exception_handler(ProviderProblem)
async def model_problem(_: Request, exc: ProviderProblem) -> JSONResponse:
    log.warning(json.dumps({"problem": str(exc)}))
    return problem(503, "MODEL_UNAVAILABLE", "The model is not available")


@app.exception_handler(service.UnknownPrompt)
async def no_prompt(_: Request, __: Exception) -> JSONResponse:
    return problem(422, "UNKNOWN_PROMPT", "This prompt version does not exist")


@app.exception_handler(RequestValidationError)
async def invalid(_: Request, exc: RequestValidationError) -> JSONResponse:
    details = [{"field": ".".join(map(str, e["loc"][1:])), "problem": e["msg"]} for e in exc.errors()[:20]]
    return problem(422, "VALIDATION_ERROR", "Some values are missing or invalid", details)


@app.exception_handler(StarletteHTTPException)
async def refused(_: Request, exc: StarletteHTTPException) -> JSONResponse:
    return problem(exc.status_code, {503: "BUSY", 401: "NOT_ALLOWED"}.get(exc.status_code, "REFUSED"), str(exc.detail))


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/ready")
async def ready(provider: Model) -> JSONResponse:
    ok = len(get_settings().key) >= 32 and await provider.check()
    return JSONResponse({"status": "ready" if ok else "not_ready"}, 200 if ok else 503)


secured = [Depends(from_api)]


@app.get("/v1/info", dependencies=secured)
async def info(provider: Model) -> schemas.Info:
    return schemas.Info(ready=await provider.check(), provider=get_settings().provider, chat_model=provider.chat_model, embed_model=provider.embed_model,
                        prompts=[schemas.PromptInfo(task=p.task, version=p.version, approved=p.approved) for p in PROMPTS.values()])


@app.post("/v1/question", dependencies=secured)
async def question(body: schemas.QuestionIn, request: Request, provider: Model) -> schemas.QuestionOut:
    """Checks a question and turns it into numbers for the search."""
    return await in_turn(request, service.question(provider, body.question))


@app.post("/v1/answer", dependencies=secured)
async def answer(body: schemas.AnswerIn, request: Request, provider: Model) -> schemas.AnswerOut:
    """Answers from the given passages only, and names them."""
    return await in_turn(request, service.answer(provider, service.choose(PROMPTS, "answer", body.prompt), body))


@app.post("/v1/summary", dependencies=secured)
async def summary(body: schemas.SummaryIn, request: Request, provider: Model) -> schemas.SummaryOut:
    return await in_turn(request, service.summary(provider, service.choose(PROMPTS, "summary", body.prompt), body))


@app.post("/v1/step", dependencies=secured)
async def step(body: schemas.StepIn, request: Request, provider: Model) -> schemas.StepOut:
    """Chooses the next step of the appointment helper. It never carries out a step."""
    return await in_turn(request, service.step(provider, service.choose(PROMPTS, "agent", body.prompt), body))


@app.post("/v1/prepare", dependencies=secured)
def prepare(body: schemas.PrepareIn) -> schemas.PrepareOut:
    """Cleans a document and cuts it into passages."""
    try:
        return schemas.PrepareOut(chunks=[schemas.ChunkOut(heading=c.heading[:300], text=c.text, hash=c.hash, flagged=c.flagged) for c in chunk(body.title, body.text)])
    except EmptyDocument as e:
        raise HTTPException(422, str(e)) from None


@app.post("/v1/embed", dependencies=secured)
async def embed(body: schemas.EmbedIn, request: Request, provider: Model) -> schemas.EmbedOut:
    return await in_turn(request, service.embed(provider, body.texts))
