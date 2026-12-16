# West Peek OS add-ons to the shared methods

`scripts/skills/methods-sync.mjs --update` copies the methods listed in `skills/methods.json` from seq-bin's
`methods/` library into `.claude/skills/`, and puts `_all.md` (and `<name>.md`, if there is one) under each.
The library holds only plain method text. Anything about West Peek OS itself (its facts, its voice, its boundary)
goes here. `tests/methodsSync.test.ts` fails if a copied skill was edited by hand or an add-on changed without
`--update`.
