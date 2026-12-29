---
title: "Design a Payment System"
summary: "Move money safely: idempotent charges, a double-entry ledger, sagas across services, and daily reconciliation."
data:
  original: true
---

## Define the contract

```step
diagram:
  type: svg
  alt: "Shopper (in focus): Pays for an order. Checkout (in focus): Takes the payment. Payment path undecided.. Flow: Shopper to Checkout: Pay $50. Checkout to Shopper: Receipt or error."
  caption: A shopper pays; how the money moves is not chosen yet.
  src: diagrams/design-payments/1.svg
```

A shopper pays for an order and gets a receipt or an error.

- A payment is **exactly once**, even when the client retries.
- Answer in **under 3 seconds**: approved, declined, or retryable.
- Never lose or invent money: every cent is **traceable**.

**Priority:** Correctness over speed. A wrong charge is worse than a slow one.

> **Assumption.** Card details are handled by the provider; they never touch our storage.

### Example state

| Item | State |
| --- | --- |
| Traffic | Estimate next |
| Retries | Undecided |
| Records | Undecided |
| Cross-service work | Undecided |

## Estimate the load

```step
diagram:
  type: svg
  alt: "Shopper (in focus): Pays for an order. Checkout (in focus): Takes the payment. Records are kept for seven years.. Flow: Shopper to Checkout: Estimate traffic."
  caption: The estimate sets how often money moves and how long records must live.
  src: diagrams/design-payments/2.svg
```

Assume **10 million payments/day** and **7 years of records**.

| Quantity | Estimate |
| --- | --- |
| Payment rate | 10M ÷ 86,400 ≈ **116/s**, ×5 peak ≈ **600/s** |
| Ledger entries | 2 per payment → **232/s** average writes |
| Records kept | 10M × 365 × 7 ≈ **25 billion payments** |
| Row size | About 300 B → **7.5 TB** before indexes |

Traffic is modest. **The risk is in correctness, not scale.**

### Example state

| Item | State |
| --- | --- |
| Traffic | **600 payments/s peak** |
| Retries | Undecided |
| Records | **25 billion rows** |
| Cross-service work | Undecided |

## Remember before you charge

```step
diagram:
  type: svg
  alt: "Shopper (in focus): Pays for an order. Checkout (in focus): Takes the payment. Idempotency store (added) (in focus): Remembers each request. Same key → same result. Flow: Shopper to Checkout: Pay with key. Checkout to Idempotency store: Check key. Idempotency store to Checkout: Seen before?."
  caption: "A retry must not charge twice: remember the request before doing the work."
  src: diagrams/design-payments/3.svg
```

The client can retry: the network ate the response, not the charge.

- The client sends an **idempotency key** (UUID) with every payment.
- The checkout stores `key → result` **before** calling the provider.
- A retry with the same key returns the **stored result**, no second charge.

| Situation | Answer |
| --- | --- |
| First request | Charge, then store the result |
| Retry, result stored | Return the stored result |
| Retry, charge in flight | Wait for the first attempt |

> **Note.** The key expires after 24 hours; older retries become new payments.

### Example state

| Item | State |
| --- | --- |
| Traffic | **600 payments/s peak** |
| Retries | **Idempotency key** |
| Records | **25 billion rows** |
| Cross-service work | Undecided |

## Charge behind one service

```step
diagram:
  type: svg
  alt: "Shopper (context): Pays for an order. Checkout (in focus): Takes the payment. Idempotency store (in focus): Remembers each request. Same key → same result. Payment service (added) (in focus): Charges the provider. One interface, many providers. Provider (added) (in focus): Moves the money. External, can time out. The provider is slow and can time out.. Flow: Checkout to Payment service: Charge $50. Payment service to Provider: Authorize. Provider to Payment service: Approved or failed."
  caption: A payment service charges the external provider behind one interface.
  src: diagrams/design-payments/4.svg
```

The payment service owns the provider call. Checkout never talks to providers.

- **One interface:** `charge(amount, card, key)` → `approved | declined | retryable`.
- Providers are slow: **8-second timeout**, then retry with the same key.
- A timeout is **unknown**, not failed — the provider may have charged.

| Provider answer | Action |
| --- | --- |
| Approved | Store success, finish the order |
| Declined | Store the decline, tell the shopper |
| Timeout / 5xx | Query the provider by key before retrying |

> **Assumption.** Every provider supports a status lookup by reference.

### Example state

| Item | State |
| --- | --- |
| Traffic | **600 payments/s peak** |
| Retries | **Idempotency key** |
| Records | **25 billion rows** |
| Cross-service work | **One payment service** |

## Write every cent twice

```step
diagram:
  type: svg
  alt: "Shopper (context): Pays for an order. Checkout (context): Takes the payment. Idempotency store (context): Remembers each request. Same key → same result. Payment service (in focus): Charges the provider. One interface, many providers. Provider (in focus): Moves the money. External, can time out. Ledger (added) (in focus): Two entries per payment. Debit and credit. The ledger must sum to zero after every transaction.. Flow: Payment service to Ledger: Write both entries. Ledger to Payment service: Committed."
  caption: "Every cent is written twice: one entry to debit, one to credit."
  src: diagrams/design-payments/5.svg
```

The **ledger** is the source of truth: two entries per payment.

- Debit the shopper's payable, credit the merchant's balance.
- Entries are **append-only**: a mistake is fixed by a reversing pair, never by an edit.
- After every transaction the ledger **sums to zero**.

| Quantity | Estimate |
| --- | --- |
| Entry rate | **232 writes/s** average |
| Immutability | No UPDATE or DELETE on entries |
| Query | Balances come from summed entries or a materialized view |

> **Note.** The provider's number and our ledger can disagree. That is what reconciliation is for.

### Example state

| Item | State |
| --- | --- |
| Traffic | **600 payments/s peak** |
| Retries | **Idempotency key** |
| Records | **Double-entry ledger** |
| Cross-service work | **One payment service** |

## Undo across services

```step
diagram:
  type: svg
  alt: "Shopper (in focus): Pays for an order. Checkout (in focus): Takes the payment. Idempotency store (context): Remembers each request. Same key → same result. Payment service (in focus): Charges the provider. One interface, many providers. Provider (in focus): Moves the money. External, can time out. Ledger (in focus): Two entries per payment. Debit and credit. Inventory (added) (in focus): Reserves the stock. Release on failure. A saga undoes the steps that already ran.. Flow: Checkout to Inventory: Reserve stock. Inventory to Payment service: Reserved → charge. Payment service to Inventory: Charge failed → release."
  caption: Reserve the stock and take the money as one unit of work, or undo both.
  src: diagrams/design-payments/6.svg
```

An order spans services: reserve stock, then charge. A **saga** keeps them consistent.

1. Checkout reserves inventory.
2. On success, the payment service charges.
3. Charge failed → **release the reservation** (compensating step).
4. Charge succeeded but order failed → **refund**.

| Choice | Effect |
| --- | --- |
| One big transaction | Ties services together; a lock or timeout blocks all |
| Saga | Each step commits alone; failures run **undo steps** in reverse |

> **Assumption.** Every step has a working undo: release, refund, cancel.

### Example state

| Item | State |
| --- | --- |
| Traffic | **600 payments/s peak** |
| Retries | **Idempotency key** |
| Records | **Double-entry ledger** |
| Cross-service work | **Saga with undo steps** |

## Reconcile every day

```step
diagram:
  type: svg
  alt: "Shopper (context): Pays for an order. Checkout (context): Takes the payment. Idempotency store (context): Remembers each request. Same key → same result. Payment service (in focus): Charges the provider. One interface, many providers. Provider (in focus): Moves the money. Sends a daily report. Ledger (in focus): Two entries per payment. Debit and credit. Inventory (context): Reserves the stock. Release on failure. Reconciliation (added) (in focus): Compares both sides. Flags every mismatch. Mismatches are queued for review, not auto-fixed.. Flow: Provider to Reconciliation: Daily report. Ledger to Reconciliation: Our records."
  caption: A daily reconciliation compares our records with the provider's.
  src: diagrams/design-payments/7.svg
```

Trust nothing that only exists on one side. Each day:

1. Pull the provider's report of **their** transactions.
2. Compare it with our ledger, key by key.
3. Queue every mismatch for a human: charged-not-recorded, recorded-not-charged, amount differs.

| Mismatch | Typical cause |
| --- | --- |
| Provider charged, we did not | Timeout after the provider committed |
| We recorded, provider did not | Provider rolled back after our write |
| Amount differs | Currency or fee rounding |

> **Note.** Reconciliation finds problems; it does not auto-fix money.

### Example state

| Item | State |
| --- | --- |
| Traffic | **600 payments/s peak** |
| Retries | **Idempotency key** |
| Records | **Ledger + daily reconciliation** |
| Cross-service work | **Saga with undo steps** |

## Survive the double charge

```step
diagram:
  type: svg
  alt: "Shopper (in focus): Pays for an order. Checkout (in focus): Takes the payment. Idempotency store (in focus): Remembers each request. Replay returns the first result. Payment service (in focus): Charges the provider. Provider timeout ≠ failure. Provider (in focus): Moves the money. May have charged anyway. Ledger (in focus): Two entries per payment. Debit and credit. Inventory (context): Reserves the stock. Release on failure. Reconciliation (in focus): Compares both sides. Flags every mismatch. The idempotency key makes the second attempt free.. Flow: Shopper to Checkout: Retry same key. Checkout to Idempotency store: Already seen. Payment service to Provider: Query status. Provider to Reconciliation: Daily report."
  caption: "The failure that matters most: the same payment arrives twice."
  src: diagrams/design-payments/8.svg
```

The worst realistic failure: the same payment charged twice.

1. The client retries with the **same key** after a timeout.
2. The idempotency store already has the key → **return the first result**.
3. If the first attempt is still in flight → the retry **waits**, then shares the result.
4. If a duplicate slipped through → reconciliation finds it and a **refund** follows.

| Signal | Action |
| --- | --- |
| Duplicate key with different amount | Reject: that is a client bug or an attack |
| Provider query disagrees with our record | Queue for reconciliation immediately |
| Idempotency store down | **Fail closed**: reject new payments, do not guess |

> **Assumption.** Failing closed is acceptable: payments pause, money stays correct.

### Example state

| Item | State |
| --- | --- |
| Traffic | **600 payments/s peak** |
| Retries | **Idempotency key, fail closed** |
| Records | **Ledger + daily reconciliation** |
| Cross-service work | **Saga with undo steps** |

## Close the design

```step
diagram:
  type: svg
  alt: "Shopper (in focus): Pays for an order. Checkout (in focus): Takes the payment. Idempotency store (in focus): Remembers each request. Same key → same result. Payment service (in focus): Charges the provider. One interface, many providers. Provider (in focus): Moves the money. External, can time out. Ledger (in focus): Two entries per payment. Debit and credit. Inventory (in focus): Reserves the stock. Release on failure. Reconciliation (in focus): Compares both sides. Flags every mismatch. Flow: Shopper to Checkout: Pay with key. Checkout to Idempotency store: Check key. Checkout to Payment service: Charge $50. Payment service to Provider: Authorize. Payment service to Ledger: Write both entries. Provider to Reconciliation: Daily report."
  caption: "The finished design: remember, charge, record, and verify."
  src: diagrams/design-payments/9.svg
```

The finished path:

1. The shopper pays with an idempotency key.
2. Checkout checks the key; a replay returns the stored result.
3. The payment service charges the provider behind one interface.
4. The ledger records debit and credit; the saga releases stock on failure.
5. Daily reconciliation compares our ledger with the provider's report.

**Tradeoffs this design accepts:**

| Choice | Cost |
| --- | --- |
| Fail closed when the store is down | Payments pause during an outage |
| Saga over one transaction | Undo steps can themselves fail and need retries |
| Daily reconciliation | Errors exist for up to a day before a human sees them |

**Extend it:** partial captures, multi-currency settlement, or an automated refund pipeline.

### Example state

| Item | State |
| --- | --- |
| Traffic | **600 payments/s peak** |
| Retries | **Idempotency key, fail closed** |
| Records | **Ledger + daily reconciliation** |
| Cross-service work | **Saga with undo steps** |
