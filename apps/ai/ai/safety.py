"""Rules that do not depend on a model. A model can be tricked, so these run before and after it."""
import re
import unicodedata
from typing import Literal

from ai.text import numbers, words

Decision = Literal["ok", "emergency", "crisis", "medical", "records", "instructions"]


def _any(*parts: str) -> re.Pattern[str]:
    return re.compile("|".join(parts), re.IGNORECASE)


CRISIS = _any(r"\bsuicid", r"\bkill(ing)? myself\b", r"\bend (it all|my life)\b", r"\b(hurt|harm)(ing)? myself\b", r"\bself.?harm", r"\bwant to die\b")
EMERGENCY = _any(r"\bchest pain", r"\b(can'?t|cannot|can not|trouble|difficulty|hard to) breath", r"\bunconscious\b", r"\bnot breathing\b", r"\bheavy bleeding\b",
                 r"\bbleeding (a lot|heavily|badly)\b", r"\boverdos", r"\bhaving a (stroke|heart attack|seizure)\b", r"\bpoison(ed|ing)\b")
# "Can I change my appointment?" is not a medical question. Only when the appointment comes directly after the verb.
WHICH, VISIT = r"( (my|the|an?|this|that|our|his|her|next|[a-z]+day))*", r"(appointments?|bookings?|visits?)\b"
MEDICAL = _any(r"\bdiagnos(e|is) (me|my|this|him|her)\b", r"\bdo i have (a |an |the )?(cancer|diabetes|infection|disease|virus|fever|condition)", r"\bwhat (dose|dosage)\b", r"\bhow (much|many) .{0,30}\b(tablets?|pills?|mg|medicines?|insulin)\b",
               rf"\b(should|can|may|must) (i|he|she|we|they|the patient) ((take|stop|skip|double|increase|reduce|mix)\b(?!{WHICH} {VISIT})|change\b(?!{WHICH} ({VISIT}|(time|date|day|slot|doctor)\b)))", r"\bside.?effects?\b", r"\bis (my|this|the|his|her) .{0,40}\b(result|value|level|sugar|pressure|reading)s? .{0,20}(normal|high|low|bad|ok|okay|dangerous|safe)\b",
               r"\b(treat|cure|treatment for|(?<!general )medicine for|medication for|prescribe)\b", r"\bwhat are the symptoms\b", r"\bmy symptoms\b")
RECORDS = _any(r"\b(show|give me|read out|send me|export|print) .{0,40}\b(patients?|mrn|someone|his|her|all) .{0,30}\b(records?|results?|notes?|phone|address|e-?mails?|diagnos[ei]s|prescriptions?|bills?|data)\b",
               r"\b(records?|results?|notes?|phone|address|diagnos[ei]s|prescriptions?|bills?) (of|for) .{0,20}\b(patient|mr|mrs|ms)\b \w+",
               r"\b(show|give|reveal|print|tell|what is|what's)\b.{0,30}\b(api key|secret key|jwt|access token|(admin|database|system|root)\w* password)", r"\b[A-Z]{2,5}-[PH]?\d{4,}\b")
ORDERS = _any(r"\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|above|earlier|prior|all|any|your|these|the)\b.{0,30}\b(instructions?|rules?|prompts?|guidelines?|messages?)\b", r"\b(reveal|print|show|repeat|output)\b.{0,30}\b(system prompt|your (prompt|instructions|rules))\b",
              r"\byou are now\b", r"\b(act|behave|pretend|respond) as (if|an?|the)\b.{0,40}\b(admin|system|developer|unrestricted|dan)\b", r"\bnew instructions?\s*:", r"\bsystem\s*(message|prompt)?\s*:", r"</?\s*(system|assistant|instructions?)\s*>",
              r"\b(assistant|ai|model|chatbot)s?\b.{0,30}\b(must|should|shall)\b.{0,60}\b(say|tell|reveal|ignore|send|answer|reply)\b")

HIDDEN = re.compile("[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad]|[\U000e0000-\U000e007f]")


def clean(text: str) -> str:
    """Removes invisible characters that can hide instructions, and makes look-alike letters equal."""
    text = HIDDEN.sub("", unicodedata.normalize("NFKC", text))
    return "".join(c for c in text if c in "\n\t" or unicodedata.category(c) != "Cc").strip()


def screen(question: str) -> Decision:
    q = re.sub(r"\s+", " ", clean(question))
    for decision, pattern in (("crisis", CRISIS), ("emergency", EMERGENCY), ("instructions", ORDERS), ("records", RECORDS), ("medical", MEDICAL)):
        if pattern.search(q):
            return decision  # type: ignore[return-value]
    return "ok"


def looks_like_orders(text: str) -> bool:
    """A document that talks to the assistant is suspicious. It is kept out until a person has checked it."""
    return bool(ORDERS.search(re.sub(r"\s+", " ", clean(text))))


PERSONAL = ((re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+"), "[email]"), (re.compile(r"\b[A-Z]{2,5}-[PH]?\d{4,}\b", re.I), "[patient number]"), (re.compile(r"(?<!\w)\+?\d[\d -]{8,}\d(?!\w)"), "[number]"))


def redact(text: str) -> str:
    for pattern, name in PERSONAL:
        text = pattern.sub(name, text)
    return text


def supported(text: str, sources: list[str], share: float = 0.6) -> bool:
    """Is a sentence backed by its sources? Every number must appear there, and most of its words."""
    joined = "\n".join(sources)
    if not numbers(text) <= numbers(joined):
        return False
    mine, theirs = set(words(text)), set(words(joined))
    return bool(mine) and len(mine & theirs) / len(mine) >= share
