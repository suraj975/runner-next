-- Which agent owns a phase run's session, so a phase on another agent starts fresh instead of resuming it (plan 14).
ALTER TABLE phase_runs ADD COLUMN provider TEXT;
