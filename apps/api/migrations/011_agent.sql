-- The appointment helper: an agent that plans in small saved steps and changes nothing without a person.

ALTER TABLE ai_settings ADD COLUMN agent_enabled boolean NOT NULL DEFAULT true, ADD COLUMN agent_prompt text;
ALTER TABLE ai_runs DROP CONSTRAINT ai_runs_kind_check, ADD CONSTRAINT ai_runs_kind_check CHECK (kind IN ('answer', 'summary', 'agent'));

CREATE TABLE agent_runs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hospital_id  uuid NOT NULL REFERENCES hospitals (id),
  user_id      uuid NOT NULL REFERENCES users (id),      -- asked for it, and is the only one who can approve it
  patient_id   uuid NOT NULL,
  source       text NOT NULL CHECK (source IN ('web', 'mcp')),
  status       text NOT NULL DEFAULT 'working' CHECK (status IN
    ('working', 'needs_input', 'waiting_approval', 'done', 'undone', 'cancelled', 'expired', 'escalated', 'refused')),
  reason       text,
  -- The checkpoint. Everything that is needed to go on after a stop. Emptied when the run ends.
  messages     jsonb NOT NULL DEFAULT '[]',
  history      jsonb NOT NULL DEFAULT '[]',
  refs         jsonb NOT NULL DEFAULT '{}',              -- short names such as T3, and the real ids behind them
  steps        integer NOT NULL DEFAULT 0,
  -- What the agent proposed. "revision" makes sure that a person approves exactly what was on the screen.
  proposal     jsonb,
  revision     integer NOT NULL DEFAULT 0,
  approved_by  uuid REFERENCES users (id),
  approved_at  timestamptz,
  result       jsonb,
  toolset      text NOT NULL,
  -- Only one process works on a run. The token proves that it is still the right one.
  lock_token   uuid,
  locked_until timestamptz,
  expires_at   timestamptz NOT NULL DEFAULT now() + interval '30 minutes',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  FOREIGN KEY (hospital_id, patient_id) REFERENCES patients (hospital_id, id),
  CONSTRAINT agent_no_action_without_approval CHECK (status NOT IN ('done', 'undone')
    OR (approved_by = user_id AND approved_at IS NOT NULL AND proposal IS NOT NULL AND result IS NOT NULL)),
  CONSTRAINT agent_proposal_to_approve CHECK (status <> 'waiting_approval' OR proposal IS NOT NULL)
);
CREATE UNIQUE INDEX agent_one_open_run_idx ON agent_runs (user_id, patient_id) WHERE status IN ('working', 'needs_input', 'waiting_approval');
CREATE INDEX agent_due_idx ON agent_runs (expires_at) WHERE status IN ('working', 'needs_input', 'waiting_approval');
CREATE TRIGGER agent_touch BEFORE UPDATE ON agent_runs FOR EACH ROW EXECUTE FUNCTION touch_row();

-- The allowed moves between states. A finished run stays finished.
CREATE FUNCTION check_agent_move() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = OLD.status OR (OLD.status, NEW.status) IN (
    ('working', 'needs_input'), ('working', 'waiting_approval'), ('working', 'escalated'), ('working', 'refused'), ('working', 'cancelled'), ('working', 'expired'),
    ('needs_input', 'working'), ('needs_input', 'cancelled'), ('needs_input', 'expired'),
    ('waiting_approval', 'done'), ('waiting_approval', 'working'), ('waiting_approval', 'needs_input'), ('waiting_approval', 'cancelled'), ('waiting_approval', 'expired'),
    ('done', 'undone')) THEN RETURN NEW;
  END IF;
  RAISE EXCEPTION 'agent run cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation', CONSTRAINT = 'allowed_transitions';
END $$;
CREATE TRIGGER agent_move BEFORE UPDATE OF status ON agent_runs FOR EACH ROW EXECUTE FUNCTION check_agent_move();

-- What happened in which order, without any content.
CREATE TABLE agent_steps (
  run_id     uuid NOT NULL REFERENCES agent_runs (id),
  position   integer NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('model', 'tool', 'person')),
  name       text NOT NULL,        -- the tool, or what the person did
  outcome    text NOT NULL,
  ms         integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, position)
);

GRANT SELECT, INSERT, UPDATE ON agent_runs TO medicore_app;
GRANT SELECT, INSERT ON agent_steps TO medicore_app;
