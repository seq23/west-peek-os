import { firmDepartmentOf, FIRM_DEPARTMENTS, type FirmDepartment } from "@shared/registry/departments";

/**
 * WHO ANSWERS, ONE NAME (1 Jan 2027 review: Parker's page and Wynn's page both said "Answers for: rooms paid for by
 * sponsors"). Only a department's owner answers for its result; everyone else in it is shown working in it.
 */
const nameOf = (d: FirmDepartment) => d.owner.replace(/^aie_/, "").replace(/^./, (c) => c.toUpperCase());

/** The line under a department's heading. */
export function DepartmentAnswer({ name }: { name: string }) {
  const d = FIRM_DEPARTMENTS.find((x) => x.name === name);
  return d ? <p className="muted small" data-testid={`department-answer-${d.id}`}>{nameOf(d)} answers for: {d.result}.</p> : null;
}

/** The line on one seat's own page. */
export function SeatAnswer({ id }: { id: string }) {
  const d = firmDepartmentOf(id);
  if (!d) return null;
  return (
    <p className="muted small" data-testid="employee-department-result">
      {d.owner === id ? `Answers for: ${d.result}.` : `Works in ${d.name}. ${nameOf(d)} answers for it.`}
    </p>
  );
}
