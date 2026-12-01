-- Local Phase 7 editor schema. The rollout migration number is reserved by
-- the roadmap and will be assigned after the prerequisite phases land.
CREATE TABLE IF NOT EXISTS schedule_rule_versions (
  id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  team_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  weekdays INTEGER NOT NULL CHECK (weekdays BETWEEN 1 AND 127),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  applies_on TEXT NOT NULL,
  ends_on TEXT CHECK (ends_on IS NULL OR ends_on >= applies_on),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  actor TEXT NOT NULL,
  PRIMARY KEY (id, revision)
);

CREATE INDEX IF NOT EXISTS idx_schedule_rule_versions_team
  ON schedule_rule_versions(team_id, id, revision DESC);

-- Audit an accepted revision in the same SQLite statement as the append.
-- The preceding revision is immutable and reachable by rule ID/revision.
CREATE TRIGGER IF NOT EXISTS audit_schedule_rule_revision
AFTER INSERT ON schedule_rule_versions
BEGIN
  INSERT INTO audit_log(actor, action, subject, detail)
  VALUES (NEW.actor, 'schedule_rule_saved', NEW.id,
    json_object('previousRevision', NEW.revision - 1, 'revision', NEW.revision,
      'from', NEW.applies_on, 'through', NEW.ends_on, 'enabled', NEW.enabled,
      'employeeId', NEW.employee_id, 'groupId', NEW.group_id,
      'weekdays', NEW.weekdays, 'start', NEW.start_time, 'end', NEW.end_time));
END;
