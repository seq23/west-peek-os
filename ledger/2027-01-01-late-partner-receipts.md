# Late partner receipts

Receipt preparation can outlast a card. The last database write before handing off the receipt now checks whether the card is still active and only then marks the receipt in flight. A card that reached DONE or CANCELLED settles without a receipt and keeps the asks from the read.

- PROVEN in local D1 with synthetic messages. Closing the card during thread lookup reproduces the stale receipt on the old path and settles as NOT_SENT with the fix.
- UNPROVEN in production. The late-receipt fixture checks the local owner page and uses a stubbed mail transport.
