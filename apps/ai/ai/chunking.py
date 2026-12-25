"""Cuts a document into passages that make sense alone."""
import hashlib
import re
from dataclasses import dataclass

from ai.safety import clean, looks_like_orders

MAX_CHARS = 900


@dataclass(frozen=True)
class Chunk:
    heading: str
    text: str
    hash: str
    flagged: bool


class EmptyDocument(ValueError):
    pass


def split_long(text: str) -> list[str]:
    if len(text) <= MAX_CHARS:
        return [text]
    parts, current = [], ""
    for piece in re.split(r"(?<=[.!?])\s+", text):
        for bit in [piece[i:i + MAX_CHARS] for i in range(0, len(piece), MAX_CHARS)]:
            if current and len(current) + len(bit) + 1 > MAX_CHARS:
                parts.append(current)
                current = bit
            else:
                current = f"{current} {bit}".strip()
    return [*parts, current]


def chunk(title: str, text: str) -> list[Chunk]:
    """Splits at headings, then joins short paragraphs. Each passage keeps its heading, because
    "It costs ₹200" means nothing without it. The same passage twice is kept once."""
    heading, blocks = "", []
    for paragraph in re.split(r"\n\s*\n", clean(text.replace("\r\n", "\n"))):
        lines = paragraph.strip().split("\n")
        while lines and (m := re.fullmatch(r"#{1,6}\s+(.+?)\s*#*", lines[0].strip())):
            heading, lines = m[1], lines[1:]
        body = "\n".join(x.strip() for x in lines).strip()
        if body:
            blocks += [(heading, part) for part in split_long(body)]
    joined: list[tuple[str, str]] = []
    for head, body in blocks:
        if joined and joined[-1][0] == head and len(joined[-1][1]) + len(body) + 1 <= MAX_CHARS:
            joined[-1] = (head, f"{joined[-1][1]}\n{body}")
        else:
            joined.append((head, body))
    chunks: dict[str, Chunk] = {}
    for head, body in joined:
        digest = hashlib.sha256(f"{title}\0{head}\0{body}".encode()).hexdigest()
        chunks.setdefault(digest, Chunk(head, body, digest, looks_like_orders(f"{head}\n{body}")))
    if not chunks:
        raise EmptyDocument("The document has no text")
    return list(chunks.values())
