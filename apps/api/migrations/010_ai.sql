-- AI: approved documents for the assistant, settings, and a record of each use.

CREATE TABLE knowledge_documents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id     uuid NOT NULL REFERENCES hospitals (id),
  title           text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  source          text NOT NULL CHECK (length(trim(source)) > 0),  -- where it comes from, for example "Policy P-12"
  audience        user_role[] NOT NULL CHECK (cardinality(audience) > 0),
  body            text NOT NULL,
  content_hash    text NOT NULL,
  version         integer NOT NULL DEFAULT 1,
  status          text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'withdrawn')),
  retain_until    date,                                 -- not used after this day
  approved_by     uuid NOT NULL REFERENCES users (id),
  indexed_version integer NOT NULL DEFAULT 0,           -- behind "version": the worker must read it again
  index_note      text,
  index_retry_at  timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hospital_id, id)
);
CREATE UNIQUE INDEX knowledge_no_copies_idx ON knowledge_documents (hospital_id, content_hash) WHERE status = 'approved';
CREATE INDEX knowledge_due_idx ON knowledge_documents (updated_at) WHERE status = 'approved' AND indexed_version < version;
CREATE TRIGGER knowledge_touch BEFORE UPDATE ON knowledge_documents FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE knowledge_chunks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id      uuid NOT NULL,
  document_id      uuid NOT NULL,
  document_version integer NOT NULL,
  position         integer NOT NULL,
  heading          text NOT NULL,
  body             text NOT NULL,
  hash             text NOT NULL,
  flagged          boolean NOT NULL DEFAULT false,      -- looks like hidden instructions: never used
  UNIQUE (document_id, document_version, position),
  FOREIGN KEY (hospital_id, document_id) REFERENCES knowledge_documents (hospital_id, id) ON DELETE CASCADE
);
CREATE INDEX knowledge_chunks_words_idx ON knowledge_chunks USING gin (to_tsvector('english', heading || ' ' || body));

-- One vector for each passage and model. A new model can be prepared while the old one is still in use.
CREATE TABLE chunk_embeddings (
  chunk_id   uuid NOT NULL REFERENCES knowledge_chunks (id) ON DELETE CASCADE,
  model      text NOT NULL,
  vector     real[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chunk_id, model)
);

CREATE FUNCTION similarity_of(a real[], b real[]) RETURNS double precision
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS
$$ SELECT CASE WHEN cardinality(a) = cardinality(b) THEN (SELECT sum(x::double precision * y) FROM unnest(a, b) AS t (x, y)) END $$;

CREATE TABLE ai_settings (
  hospital_id    uuid PRIMARY KEY REFERENCES hospitals (id),
  enabled        boolean NOT NULL DEFAULT true,
  answer_prompt  text,      -- NULL: the version that is approved in the code
  summary_prompt text,
  daily_tokens   integer NOT NULL DEFAULT 200000 CHECK (daily_tokens BETWEEN 0 AND 100000000),
  updated_by     uuid REFERENCES users (id),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- What happened, without the question, the answer or any patient data.
CREATE TABLE ai_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id  uuid NOT NULL REFERENCES hospitals (id),
  user_id      uuid NOT NULL REFERENCES users (id),
  kind         text NOT NULL CHECK (kind IN ('answer', 'summary')),
  outcome      text NOT NULL CHECK (outcome IN ('answered', 'not_found', 'refused', 'sources_only', 'cancelled', 'failed')),
  reason       text,
  model        text,
  prompt       text,
  document_ids uuid[] NOT NULL DEFAULT '{}',
  best_score   real,
  tokens_in    integer NOT NULL DEFAULT 0,
  tokens_out   integer NOT NULL DEFAULT 0,
  ms           integer NOT NULL,
  request_id   text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_runs_period_idx ON ai_runs (hospital_id, created_at DESC);

CREATE TABLE ai_feedback (
  run_id     uuid PRIMARY KEY REFERENCES ai_runs (id),
  helpful    boolean NOT NULL,
  comment    text CHECK (length(comment) <= 500),
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON knowledge_documents, ai_settings, ai_feedback TO medicore_app;
GRANT SELECT, INSERT, DELETE ON knowledge_chunks, chunk_embeddings TO medicore_app;
GRANT SELECT, INSERT ON ai_runs TO medicore_app;
