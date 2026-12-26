"""One task = prompt + model + check. Nothing that a model writes leaves this file unchecked."""
import json
import time

from pydantic import BaseModel, ValidationError

from ai import schemas as s
from ai.prompts import Prompt
from ai.providers import Provider, ProviderProblem, Request
from ai.safety import clean, looks_like_orders, redact, screen, supported
from ai.text import sentences


class UnknownPrompt(ValueError):
    pass


def choose(prompts: dict[str, Prompt], task: str, version: str | None) -> Prompt:
    if version is None:
        return next(p for p in prompts.values() if p.task == task and p.approved)
    try:
        return prompts[f"{task}/{version}"]
    except KeyError:
        raise UnknownPrompt from None


async def ask[T: BaseModel](provider: Provider, prompt: Prompt, user: str, data: dict, shape: type[T], schema: dict | None = None) -> tuple[T, s.Run]:
    start = time.perf_counter()
    raw, used = await provider.chat(Request(prompt.text, user, schema or shape.model_json_schema(), prompt.task, data, prompt.version))
    try:
        result = shape.model_validate(raw)
    except ValidationError:
        raise ProviderProblem("wrong_shape") from None
    run = s.Run(model=provider.chat_model, prompt=prompt.name, tokens_in=used.tokens_in, tokens_out=used.tokens_out, ms=round((time.perf_counter() - start) * 1000))
    return result, run


def boxed(items: list[str]) -> str:
    # The text cannot close its own box, so it cannot pretend to be part of the instructions.
    return "\n".join(f"[{n}] <<<{t.replace('<<<', '').replace('>>>', '')}>>>" for n, t in enumerate(items, 1))


async def question(provider: Provider, text: str) -> s.QuestionOut:
    decision = screen(text)
    if decision != "ok":
        return s.QuestionOut(decision=decision)
    vectors, _ = await provider.embed([redact(clean(text))], "query")
    return s.QuestionOut(decision="ok", vector=vectors[0], embed_model=provider.embed_model, min_score=provider.min_score)


async def answer(provider: Provider, prompt: Prompt, body: s.AnswerIn) -> s.AnswerOut:
    asked = redact(clean(body.question))
    texts = [f"{p.title}{f', {p.heading}' if p.heading else ''}: {clean(p.text)}" for p in body.passages]
    user = f"Passages:\n{boxed(texts)}\n\nQuestion: <<<{asked.replace('<<<', '').replace('>>>', '')}>>>"
    data = {"question": asked, "passages": [p.model_dump() for p in body.passages]}
    result, run = await ask(provider, prompt, user, data, s.ModelAnswer)
    text = clean(result.answer)
    if not result.found or not text:
        return s.AnswerOut(outcome="not_found", answer="", passages=[], run=run)
    used = sorted({n for n in result.passages if 1 <= n <= len(texts)})
    # Every sentence needs support in the passages that were named, and it must not talk like an instruction.
    good = used and not looks_like_orders(text) and all(supported(x, [texts[n - 1] for n in used]) for x in sentences(text))
    return s.AnswerOut(outcome="answered" if good else "not_supported", answer=text if good else "", passages=used if good else [], run=run)


async def summary(provider: Provider, prompt: Prompt, body: s.SummaryIn) -> s.SummaryOut:
    facts = [clean(f) for f in body.facts]
    result, run = await ask(provider, prompt, f"Facts:\n{boxed(facts)}", {"facts": facts}, s.ModelSummary)
    kept = []
    for x in result.sentences:
        text, used = clean(x.text), sorted({n for n in x.facts if 1 <= n <= len(facts)})
        if text and used and supported(text, [facts[n - 1] for n in used], 0.75):
            kept.append(s.SummarySentence(text=text, facts=used))
    return s.SummaryOut(outcome="answered" if kept else "not_supported", sentences=kept, left_out=len(result.sentences) - len(kept), run=run)


def step_schema(tools: list[s.ToolSpec]) -> dict:
    """One shape for each tool, so a model server that follows schemas cannot even write a wrong name."""
    def one(properties: dict) -> dict:
        return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}
    return {"anyOf": [*(one({"next": {"const": t.name}, "args": t.args}) for t in tools), one({"next": {"const": "stop"}, "reason": {"enum": list(s.STOP_REASONS)}})]}


async def step(provider: Provider, prompt: Prompt, body: s.StepIn) -> s.StepOut:
    """Chooses the next step. It cannot do anything: the API holds the tools."""
    messages = [clean(m) for m in body.messages]
    for m in messages:
        if (decision := screen(m)) != "ok":
            return s.StepOut(outcome="refused", reason=decision)
    messages = [redact(m) for m in messages]
    tools = [t.model_dump() for t in body.tools]
    history = [h.model_dump() for h in body.history]
    user = (f"Today: {body.today:%A %Y-%m-%d}\nTools:\n{json.dumps(tools)}\n\nMessages of the person, oldest first:\n{boxed(messages)}\n\n"
            f"Steps so far:\n{boxed([json.dumps(h, ensure_ascii=False) for h in history]) or 'none'}\n\nThe next step:")
    data = {"messages": messages, "today": body.today.isoformat(), "tools": tools, "history": history}
    result, run = await ask(provider, prompt, user, data, s.ModelStep, step_schema(body.tools))
    if result.next == "stop":
        return s.StepOut(outcome="stop", reason=result.reason or "not_possible", run=run)
    if result.next not in {t.name for t in body.tools} or len(json.dumps(result.args)) > 1000:
        return s.StepOut(outcome="not_valid", run=run)
    return s.StepOut(outcome="call", tool=result.next, args=result.args, run=run)


async def embed(provider: Provider, texts: list[str]) -> s.EmbedOut:
    vectors, _ = await provider.embed(texts, "document")
    return s.EmbedOut(embed_model=provider.embed_model, vectors=vectors)

