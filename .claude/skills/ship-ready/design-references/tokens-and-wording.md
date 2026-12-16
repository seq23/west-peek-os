# Tokens and wording (from the approved Today v4 mock, 31 Oct 2026)

## Colour tokens (light / dark)
```css
:root{
  --bg:#f7f3ec; --fg:#1f1b16; --mut:#6d6458; --card:#fffdf9; --line:#e6ddcf; --chip:#efe7d9;
  --gold:#b8923f; --red:#b3261e; --redbg:#fbe9e7; --ok:#2e6b3f; --okbg:#e7f2ea;
  color-scheme: light dark;
}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){
  --bg:#16130f; --fg:#f2ece2; --mut:#b3a897; --card:#201c17; --line:#3a332a; --chip:#2b251e;
  --gold:#d8b46a; --red:#ff8a80; --redbg:#3a1c19; --ok:#8fd19e; --okbg:#1d2e22;
}}
:root[data-theme="dark"]{ /* same dark values */ }
```
Live tokens: each OS keeps its own in the `:root` block of its design-system stylesheet.

## Type scale
`--today-1-size: 21px/600` · `--today-2: 18px/600` · `--today-3: 16px/600` · `--today-4: 15px/400`;
labels 12px mono uppercase, letter-spacing .12em; sub lines 13px muted; times 12px green.

## Spacing and shape
Rows 8px apart, 10/12px padding; section gap 12–14px; radius rows/cards 12px, buttons 8–10px,
pills 999px, banners 6–10px; tick circle 26px (sub-item 20px), row grid `30px 1fr auto`.

## Button words (use as written)
| Job | Words |
|---|---|
| Go to another screen | Open › |
| Expand / collapse here | Show more ▾ · Show less ▴ · Tap to open ▾ |
| Leave | ← Back to Today · ← Back · ✕ Close |
| Answer a drafted reply | ✓ Send as is · ✎ Change it · Not now (today only; Dismiss is separate, for good) |
| Add | + Add to today · + Add an item · + Create a gate |
| Edit defaults | Save as my default · Just for today · Reset to default |
| Remove | Remove → "Yes, remove" / "Keep" |
| Finish | Done ✓ |

## Before → after (her corrections)
| She saw | Now |
|---|---|
| "medium / 07 / Signal / 08" | a sentence that says the event first |
| `[object Object]` | a named absence ("not tracked yet") |
| Nine tabs in two rows | four tabs + ☰ More |
| Uppercase mono send button | calm green button |
| "30 days running" on day one | exact runs from when tracking began |
| A file path in a line | plain words |
| One word per line on iPhone | wrap rules + 390 px e2e guard |
| Gold tiles that looked like alerts | red banner only for real alarms; gold nudges; plain circles |
| A big input box pushing the list down | floating pill + bottom sheet, back to the same spot |
