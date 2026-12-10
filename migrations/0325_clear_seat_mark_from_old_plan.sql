-- THE CLAUDE CODE SEAT'S SPENT MARK FROM SEQ.TAYLOR'S OLD PLAN IS NOT WEST PEEK'S (wc_1d6a2b09, 9 Dec 2026).
-- On 8 Dec the laptop's claimer was told "You've hit your weekly limit · resets Dec 11" on seq.taylor's plan and its
-- device row was marked spent until 11 Dec. On 9 Dec (#685) every claimer moved to West Peek's own plan token, but the
-- mark stayed and (one seat, one plan, #681) put the whole seat out: no seat run was dispatched, so no answer could
-- clear it, and an LP card waited 36 hours. A real answer now clears every machine's mark (clearSeatExhaustion); this
-- clears the one left over. Self-correcting: if West Peek's plan is really spent, the next claim marks it again.
UPDATE subscription_seat_device SET exhausted_until = NULL, exhausted_reason = NULL
 WHERE seat = 'claude_code' AND exhausted_until IS NOT NULL AND exhausted_reason LIKE '%weekly limit%';
INSERT OR IGNORE INTO schema_version (migration) VALUES ('0325_clear_seat_mark_from_old_plan');
