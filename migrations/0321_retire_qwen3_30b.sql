-- CLOUDFLARE RETIRED @cf/qwen/qwen3-30b-a3b-fp8 ON 20 NOV 2026 (partner tail, 2 Dec 2026, TLC-4Z98SV).
-- It stayed ACTIVE here, so the read of the owner's "Approve all" walked to it as its last Workers AI
-- rung and stopped on "5028: … was deprecated on 2026-11-20". From now on runAi takes a model the vendor
-- calls retired out of the catalogue itself (providerFailure.isModelRetired); this retires the one
-- already known. Catalogue only: no business record changes.
UPDATE provider_model SET status = 'DEPRECATED'
 WHERE provider_id = 'prov_workers_ai' AND model = '@cf/qwen/qwen3-30b-a3b-fp8' AND status <> 'DEPRECATED';

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0321_retire_qwen3_30b');
