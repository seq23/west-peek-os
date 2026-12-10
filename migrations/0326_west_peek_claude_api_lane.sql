-- WEST PEEK'S OWN CLAUDE API LANE HAS A MODEL TO CALL (coordinator ruling 9 Dec 2026, logged; her ask the same day: "west
-- peek has its own claude usage ... we have credits for them to run"). When every seat of the LP row is out and one is
-- spent, LP card work runs on West Peek's own Anthropic key (WP_ANTHROPIC_API_KEY, info@westpeek; never seq.taylor's)
-- inside the existing caps ($2.50 a day, $0.75 a run), instead of waiting for days. Production on 9 Dec 2026 had
-- prov_anthropic enabled but only BENCH models, so that lane had nothing to run. This adds Claude Sonnet 5.5, ACTIVE.
-- Price read 9 Dec 2026 from the claude-api reference: $2.00 in / $10.00 out per Mtok. Anthropic's Commercial Terms
-- forbid training on customer content, so it may carry INTERNAL text. Additive only.
INSERT OR IGNORE INTO provider_model
  (id, provider_id, model, display_name, capabilities_json, context_window, max_output_tokens,
   supports_tools, supports_reasoning, latency_source, max_data_class,
   pricing_state, pricing_source_note, pricing_sourced_at, status, registered_by, firm_scope)
VALUES
  ('pm_anthropic_sonnet_55', 'prov_anthropic', 'claude-sonnet-5-5', 'Claude Sonnet 5.5',
   '["text-completion"]', 1000000, 16000, 1, 1, 'UNKNOWN', 'INTERNAL',
   'SOURCED',
   'Read 9 Dec 2026: $2.00 in / $10.00 out per Mtok. The plan''s claude_api step (boss-os chains.json): LP card work when the seats are spent, and the first read. West Peek''s own key (info@westpeek).',
   '2026-12-09', 'ACTIVE', 'migration:0326', 'west-peek');

INSERT OR IGNORE INTO provider_pricing_snapshot (id, provider_id, model, input_per_mtok_usd, output_per_mtok_usd, request_usd, captured_at)
SELECT 'pps_0326_sonnet55', 'prov_anthropic', 'claude-sonnet-5-5', 2.0, 10.0, 0.0, '2026-12-09T00:00:00.000Z'
WHERE NOT EXISTS (SELECT 1 FROM provider_pricing_snapshot WHERE id = 'pps_0326_sonnet55');

-- A registration decision on record (FIXTURE, score 0), never a fabricated benchmark: see 0184.
INSERT OR IGNORE INTO model_evaluation (id, provider_model_id, task_class, method, score, sample_size, notes, evaluated_by)
VALUES
  ('mev_0326_sonnet55', 'pm_anthropic_sonnet_55', 'first-read', 'FIXTURE', 0, 0,
   'Registration decision, 9 Dec 2026, migration 0326: the plan names a Claude API step for LP work and the first read, and production had no ACTIVE model on prov_anthropic.',
   'system');

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0326_west_peek_claude_api_lane');
