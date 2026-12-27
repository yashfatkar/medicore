"""All settings come from the environment. Nothing secret is in the code or the image."""
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BeforeValidator, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

Blank = BeforeValidator(lambda v: v or None)


# Docker puts secrets here as files, for example /run/secrets/ai_key.
SECRETS = Path("/run/secrets")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="AI_", frozen=True, secrets_dir=SECRETS if SECRETS.is_dir() else None)

    key: str = ""                                   # shared with the MediCore API
    provider: Literal["mock", "openai"] = "mock"    # "openai" = any server with that interface, such as Ollama
    base_url: str = "http://ollama:11434/v1"
    api_key: Annotated[str | None, Blank] = None    # Ollama needs none
    chat_model: str = "llama3.2:3b"
    embed_model: str = "nomic-embed-text"
    min_score: Annotated[float | None, Blank] = None  # how similar a passage must be, 0 to 1
    timeout_seconds: float = Field(120, gt=0, le=600)
    retries: int = Field(1, ge=0, le=3)
    max_tokens: int = Field(400, ge=50, le=2000)
    at_once: int = Field(2, ge=1, le=20)
    drills: bool = False                            # offers a broken prompt for the incident exercise. Never in production
    wait_seconds: float = Field(20, ge=0, le=120)   # how long a request may wait for its turn


@lru_cache
def get_settings() -> Settings:
    return Settings()
