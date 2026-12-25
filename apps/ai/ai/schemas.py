from datetime import date
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", alias_generator=to_camel, populate_by_name=True)


class QuestionIn(Model):
    question: Annotated[str, Field(min_length=1, max_length=500)]


class QuestionOut(Model):
    decision: Literal["ok", "emergency", "crisis", "medical", "records", "instructions"]
    vector: list[float] | None = None
    embed_model: str | None = None
    min_score: float | None = None


class Passage(Model):
    title: Annotated[str, Field(max_length=200)]
    heading: Annotated[str, Field(max_length=300)] = ""
    text: Annotated[str, Field(min_length=1, max_length=2000)]


class AnswerIn(QuestionIn):
    passages: Annotated[list[Passage], Field(min_length=1, max_length=8)]
    prompt: str | None = None


class Run(Model):
    """What happened, without any content. The API stores this."""
    model: str
    prompt: str
    tokens_in: int
    tokens_out: int
    ms: int


class AnswerOut(Model):
    outcome: Literal["answered", "not_found", "not_supported"]
    answer: str
    passages: list[int]
    run: Run


class SummaryIn(Model):
    facts: Annotated[list[Annotated[str, Field(min_length=1, max_length=400)]], Field(min_length=1, max_length=60)]
    prompt: str | None = None


class SummarySentence(Model):
    text: str
    facts: list[int]


class SummaryOut(Model):
    outcome: Literal["answered", "not_supported"]
    sentences: list[SummarySentence]
    left_out: int
    run: Run


class ToolSpec(Model):
    name: Annotated[str, Field(pattern=r"^[a-z_]{3,60}$")]
    description: Annotated[str, Field(max_length=500)]
    args: dict[str, Any]


class HistoryEntry(Model):
    tool: Annotated[str, Field(max_length=60)]
    args: dict[str, Any]
    result: dict[str, Any]


class StepIn(Model):
    messages: Annotated[list[Annotated[str, Field(min_length=1, max_length=300)]], Field(min_length=1, max_length=8)]
    today: date
    tools: Annotated[list[ToolSpec], Field(min_length=1, max_length=12)]
    history: Annotated[list[HistoryEntry], Field(max_length=16)] = []
    prompt: str | None = None


class StepOut(Model):
    """The next step of the agent. The API checks it again before it does anything."""
    outcome: Literal["call", "stop", "refused", "not_valid"]
    tool: str | None = None
    args: dict[str, Any] = {}
    reason: str | None = None
    run: Run | None = None


class PrepareIn(Model):
    title: Annotated[str, Field(min_length=1, max_length=200)]
    text: Annotated[str, Field(max_length=200_000)]


class ChunkOut(Model):
    heading: str
    text: str
    hash: str
    flagged: bool


class PrepareOut(Model):
    chunks: list[ChunkOut]


class EmbedIn(Model):
    texts: Annotated[list[Annotated[str, Field(min_length=1, max_length=3000)]], Field(min_length=1, max_length=32)]


class EmbedOut(Model):
    embed_model: str
    vectors: list[list[float]]


class PromptInfo(Model):
    task: str
    version: str
    approved: bool


class Info(Model):
    ready: bool
    provider: str
    chat_model: str
    embed_model: str
    prompts: list[PromptInfo]


# What the model must return. Unknown fields are refused.
class ModelAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")
    found: bool
    answer: Annotated[str, Field(max_length=1500)]
    passages: Annotated[list[int], Field(max_length=8)]


class ModelSentence(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: Annotated[str, Field(max_length=500)]
    facts: Annotated[list[int], Field(max_length=20)]


class ModelSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")
    sentences: Annotated[list[ModelSentence], Field(max_length=12)]


STOP_REASONS = ("need_task", "need_doctor", "need_date", "which_appointment", "no_appointment", "no_free_time", "not_possible")


class ModelStep(BaseModel):
    model_config = ConfigDict(extra="forbid")
    next: Annotated[str, Field(max_length=60)]
    args: dict[str, Any] = {}
    reason: Literal["need_task", "need_doctor", "need_date", "which_appointment", "no_appointment", "no_free_time", "not_possible"] | None = None
