-- Move organizations off models that are no longer offered
UPDATE organizations SET preferred_model = CASE preferred_model
  WHEN 'claude-haiku-4-5-20251001' THEN 'claude-haiku-5-5'
  WHEN 'claude-sonnet-4-6' THEN 'claude-sonnet-5-6'
  WHEN 'claude-opus-4-6' THEN 'claude-opus-5-6'
  WHEN 'gpt-4o' THEN 'gpt-6-sol'
  WHEN 'gpt-4o-mini' THEN 'gpt-6-luna'
  WHEN 'gemini-2.5-flash' THEN 'gemini-3.8-flash'
  WHEN 'gemini-2.0-flash' THEN 'gemini-3.5-flash-lite'
  ELSE preferred_model
END;--> statement-breakpoint
-- Replies from the new pipeline need checking before they go out unread
UPDATE autopilot_topics SET mode = 'shadow' WHERE mode = 'auto';
