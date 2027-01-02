# The info inbox sweep misses nothing (1 Jan 2027)

Asked for: "wren needs to let scooter take the lead on that inbox": the mail has to reach us first. Found by the round-up's panel.

- After an outage every page is read and the oldest are worked first. Before, only the newest 50 were listed and the cursor moved past the rest.
- Mail a person archived before the next sweep is still worked.
- Mail from login@, sign-in@, verify@, otp@ and code(s)@ is left in the inbox as a notice, never a card.

PROVEN by tests/firmMailbox.test.ts (each fix undone turns a test red). UNPROVEN live until a sweep runs after deploy.
