"""Words, sentences and numbers. Shared by search in test mode, chunking and the checks."""
import re

STOP = frozenset("""a an and any are as at be been but by can could did do does for from had has have he her his how i if in into is it its
may me my no not of on or our she should so than that the their them then there these they this to was we were what when where which who
why will with would you your please tell about must need want get am much many long""".split())

WORD = re.compile(r"[^\W_]+(?:[.,:]\d+)*", re.UNICODE)
NUMBER = re.compile(r"\d+(?:[.,:]\d+)*")


def stem(word: str) -> str:
    """Very simple: visits, visiting and visited become visit."""
    for end in ("ing", "ed", "es", "s"):
        if word.endswith(end) and len(word) - len(end) >= 4 and not word.endswith("ss"):
            return word[: -len(end)]
    return word


def words(text: str) -> list[str]:
    return [stem(w) for w in (m.casefold() for m in WORD.findall(text)) if w not in STOP]


def sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9₹])|\n+", text) if s.strip()]


def numbers(text: str) -> set[str]:
    return {n.replace(",", "") for n in NUMBER.findall(text)}
