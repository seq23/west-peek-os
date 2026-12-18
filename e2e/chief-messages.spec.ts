import { expect, test } from "@playwright/test";
import { PARTNERS } from "../src/shared/registry/partners";
import { chiefOfStaffFor } from "../src/shared/work/chiefOfStaff";
import { seatId } from "../src/shared/intake/emailTriggers";
import { gotoSurface } from "./support/nav";
import { provisionLocalD1, queryLocalD1 } from "./support/provision";

test.use({ viewport: { width: 390, height: 844 } });

for (const partner of PARTNERS) {
  const chief = chiefOfStaffFor(partner.fullName);
  const employeeId = seatId(chief);

  test(`${chief} accepts a message and renders a fixture reply on the employee page`, async ({ page }, testInfo) => {
    const consoleErrors: string[] = [];
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    const message = `Please outline tomorrow's handoff. TEST ${chief} ${Date.now()}`;
    await page.goto("/");
    await page.getByTestId("dev-login-email").fill(partner.email);
    await page.getByTestId("dev-login-submit").click();
    await expect(page.getByTestId("identity-status")).toContainText(partner.fullName);
    page.on("console", (entry) => {
      if (entry.type() === "error") consoleErrors.push(entry.text());
    });
    const other = PARTNERS.find((entry) => entry.firmUserId !== partner.firmUserId)!;
    const otherPath = `/api/workforce/employees/${seatId(chiefOfStaffFor(other.fullName))}/messages`;
    const headers = { "x-wpos-dev-user": partner.email };
    expect((await page.request.get(otherPath, { headers })).status()).toBe(404);
    expect((await page.request.post(otherPath, { headers, data: { message } })).status()).toBe(404);
    await gotoSurface(page, "Employees");
    if (chief === "Wren") {
      await page.getByRole("button", { name: "Pause all agents" }).click();
      await expect(page.getByText("Pause all West Peek OS agents?")).toBeVisible();
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(page.getByRole("button", { name: "Pause all agents" })).toBeVisible();
      await page.getByRole("button", { name: "Pause all agents" }).click();
      await page.getByRole("button", { name: "Confirm pause" }).click();
      await expect(page.getByText("Agents are paused.")).toBeVisible();
      await page.getByRole("region", { name: "Agent pause" }).screenshot({ path: testInfo.outputPath("agent-pause.png") });
      await page.getByRole("button", { name: "Resume agents" }).click();
      await expect(page.getByRole("button", { name: "Pause all agents" })).toBeVisible();
    } else {
      await expect(page.getByRole("button", { name: "Pause all agents" })).toHaveCount(0);
    }
    await page.getByTestId(`employee-open-${employeeId}`).click();
    const accounts = page.getByRole("region", { name: `${chief}’s Google accounts` });
    await expect(accounts).toBeVisible();
    const fixtureAddress = `${chief.toLowerCase()}@example.test`;
    provisionLocalD1(`INSERT INTO chief_google_account (principal_id, address, token_ref) VALUES ('${partner.firmUserId}', '${fixtureAddress}', 'no-provider-fixture-${employeeId}');`);
    await page.getByTestId("employee-detail-close").click();
    await page.reload();
    await page.getByTestId(`employee-open-${employeeId}`).click();
    const toggle = accounts.getByRole("switch", { name: `Access to ${fixtureAddress}` });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(accounts.getByText("Sort mail", { exact: false })).toBeVisible();
    const autoSend = accounts.getByRole("switch", { name: "Auto-send replies" });
    const watch = accounts.getByRole("switch", { name: "Daytime inbox watch" });
    for (const preference of [autoSend, watch]) {
      await expect(preference).toHaveAttribute("aria-checked", "false");
      await preference.click();
      await expect(preference).toHaveAttribute("aria-checked", "true");
      await preference.click();
      await expect(preference).toHaveAttribute("aria-checked", "false");
    }
    const reminders = accounts.getByRole("switch", { name: "Reminders" });
    await expect(reminders).toHaveAttribute("aria-checked", chief === "Walker" ? "false" : "true");
    if (chief === "Wren") {
      await reminders.click();
      await expect(accounts.getByRole("status")).toHaveText("Reminders stopped.");
      await expect(reminders).toHaveAttribute("aria-checked", "false");
      await expect(toggle).toHaveAttribute("aria-checked", "true");
    }
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await accounts.screenshot({ path: testInfo.outputPath(`${chief.toLowerCase()}-accounts.png`) });
    const box = page.getByRole("textbox", { name: `Message ${chief}` });
    await box.fill(message);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByRole("status").filter({ hasText: `Message queued for ${chief}.` })).toBeVisible();

    const [session] = queryLocalD1<{ id: string }>(
      `SELECT work_card_id AS id FROM partner_session WHERE source = 'PAGE' AND request_text = '${message.replaceAll("'", "''")}'`,
    );
    expect(session?.id).toBeTruthy();
    const reply = { phase: "SESSION", status: "ok", asks: [{ status: "DONE", words: "Outline the handoff", why: "Drafted" }], reply: "Start with the intake queue, then review the open decisions." };
    provisionLocalD1(
      `UPDATE partner_session SET report_json = '${JSON.stringify(reply)}' WHERE work_card_id = '${session!.id}';
       UPDATE work_card SET state = 'DONE' WHERE id = '${session!.id}';`,
    );
    await page.getByTestId("employee-detail-close").click();
    await page.getByTestId(`employee-open-${employeeId}`).click();
    await expect(page.getByText(reply.reply)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(consoleErrors).toEqual([]);
    await page.getByRole("region", { name: `Messages with ${chief}` }).screenshot({ path: testInfo.outputPath(`${chief.toLowerCase()}.png`) });
  });
}
