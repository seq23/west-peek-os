/** Said under a box whose record changed after this partner started typing in it (see `useRecordBox`). */
export function ChangedNote({ to }: { to: string | null }): JSX.Element {
  return (
    <span className="small" aria-live="polite">
      {to === null ? "" : `The other partner changed this to ${to ? `"${to}"` : "empty"}. Your words are still in the box.`}
    </span>
  );
}
