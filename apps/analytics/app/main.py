"""MediCore analytics service. Reports arrive in Part 5.

It owns no business data and never produces diagnoses or treatment advice.
"""
from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI(title="MediCore Analytics", version="0.1.0")


class Health(BaseModel):
    status: str


@app.get("/health")
async def health() -> Health:
    return Health(status="ok")
