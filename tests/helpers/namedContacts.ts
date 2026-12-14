/**
 * THE OLD FIXTURES' CONTACTS ARE CHECKED PEOPLE (13 Dec 2026). Wynn writes only to a named person a model has read
 * (services/tlcNamedPerson.ts). Suites about other rules call this once after the migrations: every contact they insert with
 * a name is recorded as a checked person. An unnamed contact stays unnamed, so the rule itself is never switched off.
 */
export async function contactsAreChecked(db: D1Database): Promise<void> {
  for (const table of ["tlc_deal", "tlc_prospect"]) {
    await db.prepare(
      `CREATE TRIGGER test_checked_${table} AFTER INSERT ON ${table} WHEN TRIM(COALESCE(NEW.contact_name, '')) <> '' BEGIN
         INSERT OR IGNORE INTO tlc_person_check (name_key, email, is_person, on_page, checked_at) VALUES (lower(trim(NEW.contact_name)), lower(NEW.contact_email), 1, 1, '2026-01-01T00:00:00.000Z'); END`,
    ).run();
  }
}
