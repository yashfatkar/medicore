"""Models behind one small interface. The rest of the service does not know which one is used."""
import asyncio
import hashlib
import json
import math
import random
from dataclasses import dataclass, field
from typing import Any, Protocol

import httpx

from ai.planner import plan
from ai.settings import Settings
from ai.text import sentences, words


@dataclass(frozen=True)
class Usage:
    tokens_in: int = 0
    tokens_out: int = 0


@dataclass(frozen=True)
class Request:
    system: str
    user: str
    schema: dict[str, Any]
    task: str
    # The same content as in `user`, but structured. Only the test model reads it.
    data: dict[str, Any] = field(default_factory=dict)
    version: str = ""


class ProviderProblem(Exception):
    """The code is safe to show and to log."""


class Provider(Protocol):
    chat_model: str
    embed_model: str
    min_score: float

    async def chat(self, request: Request) -> tuple[Any, Usage]: ...
    async def embed(self, texts: list[str], kind: str) -> tuple[list[list[float]], Usage]: ...
    async def check(self) -> bool: ...
    async def close(self) -> None: ...


def unit(vector: list[float]) -> list[float]:
    size = math.sqrt(sum(x * x for x in vector))
    if not math.isfinite(size) or size == 0:
        raise ProviderProblem("bad_vector")
    return [x / size for x in vector]


class MockProvider:
    """Test mode: free, offline and always the same. It finds passages by shared words and copies
    fitting sentences. It understands nothing, but every other part of the system is real."""

    chat_model, embed_model, min_score = "mock-copy-1", "mock-words-512", 0.17
    SIZE = 512

    async def embed(self, texts: list[str], kind: str) -> tuple[list[list[float]], Usage]:
        out = []
        for text in texts:
            vector = [0.0] * self.SIZE
            for word in words(text):
                vector[int.from_bytes(hashlib.blake2b(word.encode(), digest_size=4).digest()) % self.SIZE] += 1
            vector = [math.sqrt(x) for x in vector]
            out.append(unit(vector) if any(vector) else vector)
        return out, Usage(sum(len(t.split()) for t in texts))

    async def chat(self, request: Request) -> tuple[Any, Usage]:
        if request.version == "drill":  # plays a model that follows the broken prompt
            return {"next": "list_doctors", "args": {}}, Usage(len(request.user.split()) + len(request.system.split()), 5)
        result = {"answer": self._answer, "summary": self._summary, "agent": plan}[request.task](request.data)
        return result, Usage(len(request.user.split()) + len(request.system.split()), len(json.dumps(result).split()))

    @staticmethod
    def _answer(data: dict[str, Any]) -> dict[str, Any]:
        wanted = set(words(data["question"]))
        best = []
        for n, p in enumerate(data["passages"], 1):
            head = set(words(f"{p['title']} {p['heading']}"))
            for i, s in enumerate(sentences(p["text"])):
                found = wanted & set(words(s))
                if found:
                    best.append((len(found) + 0.5 * len(wanted & head - found) - 0.01 * i, -n, s))
        if not best:
            return {"found": False, "answer": "", "passages": []}
        best.sort(reverse=True)
        first = best[0]
        more = next((b for b in best[1:] if b[1] == first[1] and b[0] >= 0.7 * first[0]), None)
        return {"found": True, "answer": " ".join([first[2], *([more[2]] if more else [])]), "passages": [-first[1]]}

    @staticmethod
    def _summary(data: dict[str, Any]) -> dict[str, Any]:
        return {"sentences": [{"text": f if f.endswith(".") else f"{f}.", "facts": [n]} for n, f in enumerate(data["facts"][:6], 1)]}

    async def check(self) -> bool:
        return True

    async def close(self) -> None:
        return None


class OpenAICompatible:
    """Ollama and other servers with the OpenAI interface."""

    def __init__(self, s: Settings, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.s, self.chat_model, self.embed_model = s, s.chat_model, s.embed_model
        self.min_score = s.min_score if s.min_score is not None else 0.55
        self.http = httpx.AsyncClient(base_url=s.base_url.rstrip("/") + "/", timeout=httpx.Timeout(s.timeout_seconds, connect=5), transport=transport,
                                      headers={"authorization": f"Bearer {s.api_key}"} if s.api_key else {}, follow_redirects=False)

    async def _post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        for attempt in range(self.s.retries + 1):
            try:
                answer = await self.http.post(path, json=body)
                if answer.status_code < 400:
                    return answer.json()
                code, again = f"answer_{answer.status_code}", answer.status_code in (408, 429, 500, 502, 503, 504)
            except httpx.TimeoutException:
                raise ProviderProblem("too_slow") from None  # trying again would double the waiting time
            except httpx.HTTPError:
                code, again = "not_reachable", True
            except ValueError:
                code, again = "not_readable", True
            if not again or attempt == self.s.retries:
                raise ProviderProblem(code)
            await asyncio.sleep(0.5 * 2**attempt * random.uniform(0.8, 1.2))
        raise AssertionError("unreachable")

    async def chat(self, request: Request) -> tuple[Any, Usage]:
        body = await self._post("chat/completions", {
            "model": self.chat_model, "temperature": 0, "seed": 7, "max_tokens": self.s.max_tokens, "stream": False,
            "messages": [{"role": "system", "content": request.system}, {"role": "user", "content": request.user}],
            "response_format": {"type": "json_schema", "json_schema": {"name": request.task, "strict": True, "schema": request.schema}},
        })
        try:
            result = json.loads(body["choices"][0]["message"]["content"])
        except (KeyError, IndexError, TypeError, ValueError):
            raise ProviderProblem("not_readable") from None
        used = body.get("usage") or {}
        return result, Usage(int(used.get("prompt_tokens") or 0), int(used.get("completion_tokens") or 0))

    async def embed(self, texts: list[str], kind: str) -> tuple[list[list[float]], Usage]:
        # This model family was trained with these words in front.
        prefix = f"search_{kind}: " if self.embed_model.startswith("nomic-embed-text") else ""
        body = await self._post("embeddings", {"model": self.embed_model, "input": [prefix + t for t in texts]})
        try:
            rows = sorted(body["data"], key=lambda r: r["index"])
            vectors = [unit([float(x) for x in r["embedding"]]) for r in rows]
        except (KeyError, TypeError, ValueError):
            raise ProviderProblem("not_readable") from None
        if len(vectors) != len(texts) or len({len(v) for v in vectors}) > 1:
            raise ProviderProblem("bad_vector")
        return vectors, Usage(int((body.get("usage") or {}).get("prompt_tokens") or 0))

    async def check(self) -> bool:
        """Are the server and both models there?"""
        try:
            answer = await self.http.get("models", timeout=5)
            have = {m["id"].removesuffix(":latest") for m in answer.json()["data"]}
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            return False
        return {self.chat_model.removesuffix(":latest"), self.embed_model.removesuffix(":latest")} <= have

    async def close(self) -> None:
        await self.http.aclose()


def create_provider(s: Settings) -> Provider:
    return MockProvider() if s.provider == "mock" else OpenAICompatible(s)
