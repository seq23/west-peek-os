# One department map for the firm's AI employees

Built: eleven departments in `src/shared/registry/departments.ts`, each with one owner, its seats and one result. The
Employees page groups by it. The owner is named under each heading; other seats say who answers. A profile can no
longer be given a different department, since that only moved its chat room. Rooms are titled Team rooms.

PROVEN: `tests/firmDepartments.test.ts`, `tests/workforce.test.ts` (local test database, rendered components).
UNPROVEN: the live page, which changes on deploy.

## After review (failed at 4170b708)

Every seat said "Answers for", so two people claimed sponsors. Only the owner says it now.
