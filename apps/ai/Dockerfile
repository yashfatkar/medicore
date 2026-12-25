FROM python:3.13-slim AS base
WORKDIR /srv
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY ai ./ai
COPY prompts ./prompts

FROM base AS test
COPY requirements-dev.txt pytest.ini ./
RUN pip install --no-cache-dir -r requirements-dev.txt
COPY tests ./tests
CMD ["pytest", "-q", "-p", "no:cacheprovider"]

FROM base AS runtime
RUN useradd --system --no-create-home medicore
USER medicore
EXPOSE 8100
CMD ["uvicorn", "ai.main:app", "--host", "0.0.0.0", "--port", "8100"]
