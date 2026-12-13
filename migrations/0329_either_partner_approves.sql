-- 0329 — One yes from EITHER managing partner approves a site job (her ruling, 13 Dec 2026).
--
-- "going forward scooter should NEVER have to wait for me to approve anything and it can be either me OR him".
-- 0220's force trigger and 0241's plan and landing triggers refused everyone but the card's CURRENT primary, so a yes
-- from the other partner was an abort. Each is replaced: the approver on the record must be an ACTIVE managing partner,
-- whoever asked. A missing approver, an employee, an inactive partner or a name nobody can check is refused.
--
-- The plan has three other approvers the Worker writes, each checked against its own exact form: the request itself
-- ("request:<card> …", every decision recommended), Porter with no partner decision to make, and a partner who
-- pre-approved in the request ("<partner id> (pre-approved …"). None of them ever approves a landing.
--
-- KEPT AS THEY ARE: 0240 (an approval binds to the latest preview), 0219 and 0220's merge triggers, and 0241's
-- secondary-is-not-the-primary. The fund deck is not here: it needs both partners (services/deckPreview.ts).
-- Triggers only, no column and no row changed; rows already approved are not re-judged. Re-applying it is a no-op.

DROP TRIGGER IF EXISTS trg_web_property_change_force_is_the_requester;
DROP TRIGGER IF EXISTS trg_web_property_change_plan_approval_is_the_primary;
DROP TRIGGER IF EXISTS trg_web_property_change_land_approval_is_the_primary;

DROP TRIGGER IF EXISTS trg_web_property_change_force_is_a_partner;
CREATE TRIGGER trg_web_property_change_force_is_a_partner
BEFORE UPDATE OF forced_by ON web_property_change
WHEN NEW.forced_by IS NOT NULL AND NEW.forced_by IS NOT OLD.forced_by
  AND NOT EXISTS (
    SELECT 1 FROM firm_user f JOIN firm_user_role r ON r.firm_user_id = f.id AND r.role_id = 'role_managing_partner'
     WHERE f.status = 'ACTIVE' AND f.id = NEW.forced_by
  )
BEGIN
  SELECT RAISE(ABORT, 'only an active managing partner can force a change to production (0329)');
END;

DROP TRIGGER IF EXISTS trg_web_property_change_plan_approval_is_a_partner;
CREATE TRIGGER trg_web_property_change_plan_approval_is_a_partner
BEFORE UPDATE OF plan_approved_at, plan_approved_by ON web_property_change
WHEN NEW.plan_approved_at IS NOT NULL
  AND (OLD.plan_approved_at IS NULL OR NEW.plan_approved_by IS NOT OLD.plan_approved_by)
  AND COALESCE(NEW.plan_approved_by, '') NOT LIKE 'request:' || NEW.work_card_id || ' (%'
  AND COALESCE(NEW.plan_approved_by, '') NOT LIKE 'aie_porter (no partner decisions%'
  AND NOT EXISTS (
    SELECT 1 FROM firm_user f JOIN firm_user_role r ON r.firm_user_id = f.id AND r.role_id = 'role_managing_partner'
     WHERE f.status = 'ACTIVE'
       AND (NEW.plan_approved_by = f.id OR lower(NEW.plan_approved_by) = lower(f.email) OR NEW.plan_approved_by LIKE f.id || ' (pre-approved%')
  )
BEGIN
  SELECT RAISE(ABORT, 'only an active managing partner can approve the plan (0329)');
END;

DROP TRIGGER IF EXISTS trg_web_property_change_land_approval_is_a_partner;
CREATE TRIGGER trg_web_property_change_land_approval_is_a_partner
BEFORE UPDATE OF land_approved_at, land_approved_by ON web_property_change
WHEN NEW.land_approved_at IS NOT NULL
  AND (OLD.land_approved_at IS NULL OR NEW.land_approved_by IS NOT OLD.land_approved_by)
  AND NOT EXISTS (
    SELECT 1 FROM firm_user f JOIN firm_user_role r ON r.firm_user_id = f.id AND r.role_id = 'role_managing_partner'
     WHERE f.status = 'ACTIVE' AND (NEW.land_approved_by = f.id OR lower(NEW.land_approved_by) = lower(f.email))
  )
BEGIN
  SELECT RAISE(ABORT, 'only an active managing partner can approve the landing (0329)');
END;

INSERT OR IGNORE INTO schema_version (migration) VALUES ('0329_either_partner_approves');
