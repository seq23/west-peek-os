import { useState } from "react";

/**
 * A BOX THAT SHOWS A SAVED VALUE (2 Jan 2027). A card now stays on screen while its record is read again, so a box
 * filled once would keep the old value and save it back over the other partner's newer one. Until this partner types,
 * the box shows the record. Once they have typed, their words stay, and `changedTo` is the record's new value if it
 * changed after they started. A box that holds what the record says is no longer their own and follows it again.
 */
export function useRecordBox(recorded: string): {
  value: string;
  changedTo: string | null;
  type: (value: string) => void;
  /** Called after a save: what was sent is the trimmed value, so the box holds the same and follows the record. */
  trim: () => void;
} {
  const [typed, setTyped] = useState<{ value: string; from: string } | null>(null);
  if (typed !== null && typed.value === recorded) setTyped(null);
  return {
    value: typed ? typed.value : recorded,
    changedTo: typed && typed.from !== recorded ? recorded : null,
    type: (value) => setTyped((t) => ({ value, from: t ? t.from : recorded })),
    trim: () => setTyped((t) => t && { ...t, value: t.value.trim() }),
  };
}
