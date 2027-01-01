## Full company names, one never-retry list, and a moved site's address (2027-01-01)

- A deck card's company is matched on its whole name; a short name no longer takes the record of a longer name that starts with it.
- A chief's hand-back and a block's "try again" read one never-retry list, and a hand-back counts toward the weekly retry cap.
- The Worker now reads the repo and web addresses a site job reports (it dropped them, so a moved site never took its new
  address). The address is stored only after a landing, or from the plan of a job with nothing built or approved.
- From the #975 and #978 reviews: a landing review the script itself routes as private posts no notes on the public pull
  request; two missing files whose names differ only in punctuation stay two; the first ask lists an item once.
- From the #979 review: both READMEs and two docs point at `ledger/`.
- PROVEN by the changed tests on a local D1. UNPROVEN in production.
- Not covered: a job across several repos records no address at landing; key names, the GitHub repo and README
  constraints in the same report are still not read.
