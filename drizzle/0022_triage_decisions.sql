ALTER TABLE "autopilot_evaluations" ADD COLUMN "triage_decisions" jsonb;--> statement-breakpoint
-- These providers now triage with a decision model, whose confidence scores
-- differ from the old ones, so their live topics need checking again
UPDATE autopilot_topics SET mode = 'shadow'
WHERE mode = 'auto' AND org_id IN (
  SELECT id FROM organizations
  WHERE preferred_model NOT LIKE 'claude-%' AND preferred_model NOT LIKE 'mistral-%'
);
