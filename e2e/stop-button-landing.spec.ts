import { expect, test } from "@playwright/test";
import { provisionLocalD1 } from "./support/provision";

/**
 * SCOOTER PRESSES STOP ON HIS PHONE WHILE THE CHANGE IS GOING LIVE (13 Dec 2026). The Mac holds the landing, so the screen
 * may only say what is certain, where he can see it: the button is at the foot of a long card, the answer at its head.
 */
test.use({ viewport: { width: 390, height: 844 } });

/** A site job whose landing the Mac has claimed. */
const landing = (id: string) => provisionLocalD1(`INSERT INTO work_card (id, title, description, owner_type, owner_id, state, priority, privacy_label, firm_scope, created_by, kind, requested_by_email, request_json, work_attempts) VALUES ('${id}', 'Change joinwestpeek.com: the beats button', 'x', 'AI', 'aie_porter', 'IN_PROGRESS', 'NORMAL', 'INTERNAL', 'west-peek', 'test', 'WEB_PROPERTY_CHANGE', 'scooter@westpeek.ventures', '{"property_host":"joinwestpeek.com","ask":"the beats button","target_repo":"join-west-peek-main"}', 1); INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, plan_filed_at, asks_json, plan_approved_at, plan_approved_by, pr_url, pr_number, branch, check_state, check_green_at, preview_url, preview_emailed_at, publish_ready, preview_only, land_approved_at, land_approved_by, current_run_id) VALUES ('${id}', 'join-west-peek-main', 'joinwestpeek.com', 'the beats button', 'LAND', '2026-12-13T10:00:00.000Z', '[]', '2026-12-13T10:01:00.000Z', 'fu_scooter_taylor', 'https://github.com/seq23/join-west-peek-main/pull/21', 21, 'porter/x', 'GREEN', '2026-12-13T10:30:00.000Z', 'https://x.pages.dev', '2026-12-13T10:31:00.000Z', 0, 1, '2026-12-13T10:40:00.000Z', 'fu_sequoia_taylor', 'run_${id}'); INSERT INTO subscription_seat_run (id, seat, purpose, prompt, model_access, work_card_id, run_kind, job_json, status, attempt_count, claimed_by, claimed_at, progressed_at, max_seconds) VALUES ('run_${id}', 'claude_code', 'LAND', 'x', 'PUBLIC_MODEL_APPROVED', '${id}', 'LOCAL_JOB', '{"phase":"LAND"}', 'CLAIMED', 1, 'mac-1-jobs', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'), 1800);`);

for (const press of ["stop", "hold"] as const) {
  test(`${press} while the Mac is landing it: says it stops if there is still time, in view, and the card is not called finished`, async ({ page }) => {
    const id = `wc_e2e_${press}`;
    landing(id);
    await page.goto("/");
    await page.getByTestId("dev-login-email").fill("scooter@westpeek.ventures");
    await page.getByTestId("dev-login-submit").click();
    await expect(page.getByTestId("identity-status")).toContainText("Scooter");
    await page.goto(`/#/work/${id}`);
    if (press === "stop") await page.getByTestId(`work-card-drop-${id}`).click();
    else {
      await page.getByTestId("work-card-hold-inline").click();
      await page.getByTestId("work-card-hold-reason").fill("not before the event");
      await page.getByTestId("work-card-hold-submit").click();
    }
    const answer = page.getByTestId("work-card-page-message");
    await expect(answer).toContainText("It stops if there is still time, and you will both hear which by email.");
    await expect(answer).toBeInViewport({ ratio: 1 });
    await expect(answer).not.toContainText(/cancelled|nothing (goes|went) live/i);
    // Neither "Reopen" (finished) nor gone from his hands: the button is still there, and pressing it again is safe.
    await expect(page.getByTestId(`work-card-drop-${id}`)).toBeVisible();
    await expect(page.getByTestId("work-card-reopen")).toHaveCount(0);
  });
}
