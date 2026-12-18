/** The calendar day in Central time (America/Chicago) as YYYY-MM-DD: the partners' day, DST included. */
const CENTRAL_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" });
export function centralDay(at: Date = new Date()): string {
  return CENTRAL_DAY.format(at);
}

/**
 * The UTC instants a Central day starts and ends (end exclusive), as the 'YYYY-MM-DDTHH:MM:SS.sssZ' text the database
 * stores. A Central day is 23, 24 or 25 hours across a clock change, so the start is found, never added to.
 */
export function centralDayBounds(day: string): { start: string; end: string } {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const startOf = (year: number, month: number, date: number) => {
    // Central is UTC-5 (daylight) or UTC-6 (standard): the start of the day is one of those two midnights.
    for (const hours of [5, 6]) {
      const at = new Date(Date.UTC(year, month - 1, date, hours));
      if (centralDay(at) === centralDay(new Date(Date.UTC(year, month - 1, date, 12))) && centralDay(new Date(at.getTime() - 1)) !== centralDay(at)) return at;
    }
    throw new Error("CENTRAL_DAY_BOUNDS");
  };
  return { start: startOf(y, m, d).toISOString(), end: startOf(...(nextDay(y, m, d))).toISOString() };
}
function nextDay(y: number, m: number, d: number): [number, number, number] {
  const n = new Date(Date.UTC(y, m - 1, d + 1));
  return [n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate()];
}
