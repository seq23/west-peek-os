# Seat attachment proof renewal

After an empty claim, the claimer checks whether an eligible seat's image or PDF proof is missing or at least 21 days old. It runs the existing synthetic-file probe at most once per seat per day and records its attempt before starting. Codex renewal uses the backup switch returned by the claim service and requires a subscription login. The claimer reports unavailable proof as a fault, and a blocked file read tells the operator when an awake seat lacks current proof.

- PROVEN with an offline claimer self-test and local D1 fixtures. The self-test covers renewal, cooldown and the backup switch. The Worker tests cover the switch on an empty claim and the missing-proof diagnostic.
- UNPROVEN with real subscription seats or a deployed Worker.
