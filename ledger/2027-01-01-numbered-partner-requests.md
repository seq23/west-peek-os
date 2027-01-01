## Numbered partner requests (2027-01-01)

- Every brief carries the partner's email word for word beside the numbered list, so no parsing rule can lose a word. Where the two differ, his words win.
- The model's asks are used as it gave them. Code only numbers them, drops a repeat, and turns an ask with words that are not his into a question to him.
- When he numbers his changes, each item is one ask. The model's other asks are added. A sentence or bullet outside the list that no ask or question holds is noted.
- The model is told that a line above a list applies to every item under it.
- With no model answering, no paragraph outside the list is guessed to be an ask.
- Synthetic parser tests with a recorded model reply, plus one live read of a made-up email. Production behaviour UNPROVEN.
