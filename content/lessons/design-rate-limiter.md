---
title: "Design a Rate Limiter"
summary: "Protect an API with limits: count the calls, choose the window, and decide what happens when the count store fails."
data:
  original: true
---

## Define the contract

```step
diagram:
  type: svg
  alt: "Client (in focus): Sends requests. API servers (in focus): Serve the business API. Internal design undecided.. Flow: Client to API servers: Send request. API servers to Client: Accept or 429."
  caption: The client sends requests; the limit rule and its storage are not chosen yet.
  src: diagrams/design-rate-limiter/1.svg
```

Protect the API from too many calls from one caller.

- Reject a call over the limit with **HTTP 429**.
- Answer fast: the check adds little delay.
- Count **per user and per route**.

**Priority:** Protect the service first. Fairness across regions comes later.

> **Assumption.** The caller is identified by an API key. Auth design is out of scope.

### Example state

| Item | State |
| --- | --- |
| Traffic | Estimate next |
| Limit rule | Undecided |
| Count store | Undecided |
| Failure mode | Undecided |

## Estimate the load

```step
diagram:
  type: svg
  alt: "Client (in focus): Sends requests. API servers (in focus): Serve the business API. Peak: 10,000 requests per second.. Flow: Client to API servers: Estimate traffic."
  caption: The estimate sets the peak rate and how long a count must be kept.
  src: diagrams/design-rate-limiter/2.svg
```

Assume **10,000 requests/s** at peak and a limit of **100 calls per minute** per user and route.

| Quantity | Estimate |
| --- | --- |
| Peak check rate | **10,000 checks/s** |
| Window | 60 s |
| Active keys | 10,000/s × 60 s = **600,000 keys** at peak |
| Count size | About 50 B per key → **30 MB** live |

The count fits in memory. The design question is **where the count lives** so every instance agrees.

### Example state

| Item | State |
| --- | --- |
| Traffic | **10,000 checks/s peak** |
| Limit rule | **100 per minute** |
| Count store | Undecided |
| Failure mode | Undecided |

## Check before the work

```step
diagram:
  type: svg
  alt: "Client (in focus): Sends requests. Rate limiter (added) (in focus): Rejects over-limit calls. Runs in process. API servers (in focus): Serve the business API. Flow: Client to Rate limiter: Send request. Rate limiter to API servers: Check then forward."
  caption: A limiter in front of the work rejects early and runs in every instance.
  src: diagrams/design-rate-limiter/3.svg
```

Put a limiter **in front of** the business logic so rejected calls never reach it.

- Every API instance runs the check.
- The check is one lookup and one compare: **microseconds**.
- A reject returns 429 with a `Retry-After` header.

> **Problem.** Each instance counts on its own. With 10 instances, a user gets **10 × the limit**. Counts also reset on restart.

### Example state

| Item | State |
| --- | --- |
| Traffic | **10,000 checks/s peak** |
| Limit rule | **100 per minute** |
| Count store | **In process** |
| Failure mode | Restart loses counts |

## Share one count

```step
diagram:
  type: svg
  alt: "Client (context): Sends requests. Rate limiter (in focus): Rejects over-limit calls. Reads the shared count. API servers (in focus): Serve the business API. Counter store (added) (in focus): Keeps counts with a TTL. Atomic increment. Each instance must see the same count.. Flow: Rate limiter to Counter store: INCR and expire. Counter store to Rate limiter: New count."
  caption: One shared counter keeps every instance on the same count.
  src: diagrams/design-rate-limiter/4.svg
```

Move the count to a **shared store** so all instances read the same number.

- `INCR` the key and `EXPIRE` it in one atomic step.
- Redis answers in **under a millisecond** on the same network.
- The TTL clears old keys; no cleanup job is needed.

| Quantity | Estimate |
| --- | --- |
| Store ops | 10,000 INCR + 10,000 EXPIRE/s → batch with pipeline |
| Memory | **30 MB** plus overhead |
| Added latency | About **1 ms** per check |

> **Note.** One round trip per check is the cost of an exact shared count.

### Example state

| Item | State |
| --- | --- |
| Traffic | **10,000 checks/s peak** |
| Limit rule | **100 per minute** |
| Count store | **Shared, atomic** |
| Failure mode | Store down blocks the check |

## Choose the window

```step
diagram:
  type: svg
  alt: "Client (context): Sends requests. Rate limiter (in focus): Rejects over-limit calls. Fixed window counter. API servers (context): Serve the business API. Counter store (in focus): Keeps counts with a TTL. One key per window. A fixed window allows twice the limit at the boundary.. Flow: Rate limiter to Counter store: Count in this window. Counter store to Rate limiter: Count and TTL."
  caption: A fixed window is cheap but allows a burst across the boundary.
  src: diagrams/design-rate-limiter/5.svg
```

The window shape decides how strict the limit is.

| Algorithm | Cost | Weakness |
| --- | --- | --- |
| Fixed window | One counter | **Burst across the boundary: 2× the limit** |
| Sliding window log | One entry per call | Memory grows with traffic |
| Sliding window counter | Two counters | Approximate, but cheap |

A fixed window is one key with a TTL at the window edge. A caller can send 100 calls at the end of a window and 100 more at the start of the next: **200 calls in one minute**.

> **Assumption.** For this design, a small burst at the boundary is acceptable.

### Example state

| Item | State |
| --- | --- |
| Traffic | **10,000 checks/s peak** |
| Limit rule | **100 per minute, fixed window** |
| Count store | **Shared, atomic** |
| Failure mode | Boundary burst allowed |

## Smooth bursts with tokens

```step
diagram:
  type: svg
  alt: "Client (context): Sends requests. Rate limiter (in focus): Rejects over-limit calls. Token bucket Refill and burst size. API servers (context): Serve the business API. Counter store (in focus): Keeps counts with a TTL. Tokens left + last refill. A token bucket allows short bursts by design.. Flow: Rate limiter to Counter store: Take one token. Counter store to Rate limiter: Tokens left."
  caption: A token bucket smooths bursts with a refill rate and a burst size.
  src: diagrams/design-rate-limiter/6.svg
```

A **token bucket** fixes the boundary burst.

- The bucket holds up to **B tokens** (the burst size).
- Tokens refill at a **steady rate**, for example 100 per minute.
- Each call takes one token. No token means reject.

The store keeps two values per key: `tokens left` and `last refill time`. Refill is computed on read, so no background job runs.

| Parameter | Value |
| --- | --- |
| Refill rate | 100 tokens/minute |
| Burst size | 100 tokens |
| Cost per call | One read, maybe one write |

> **Note.** The burst is now bounded by the bucket size, not by window edges.

### Example state

| Item | State |
| --- | --- |
| Traffic | **10,000 checks/s peak** |
| Limit rule | **100 per minute, token bucket** |
| Count store | **Shared, atomic** |
| Failure mode | Boundary burst allowed |

## Survive a slow store

```step
diagram:
  type: svg
  alt: "Client (in focus): Sends requests. Rate limiter (in focus): Rejects over-limit calls. Store slow or down Fail open or closed. API servers (in focus): Serve the business API. Counter store (in focus): Keeps counts with a TTL. May be unavailable. Decide fail-open or fail-closed before launch.. Flow: Client to Rate limiter: Send request. Rate limiter to API servers: Allow or hold. Rate limiter to Counter store: Read with timeout."
  caption: When the store is slow or down, the fallback decides the outcome.
  src: diagrams/design-rate-limiter/7.svg
```

The count store can be slow or down. Decide the answer **before** it happens.

| Choice | Effect |
| --- | --- |
| **Fail open** | Store down → allow all calls. Service stays up, limit is lost. |
| **Fail closed** | Store down → reject all calls. Limit holds, service stops. |
| **Serve stale** | Keep the last known count in local memory for a short time. |

- Put a **timeout** on the store call: 10 ms is enough.
- Fail open fits most APIs: an overload still hits the normal backpressure (load shedding, autoscaling).
- Fail closed fits payment and abuse-sensitive routes.

> **Assumption.** This design fails open, with an alert when the store is unavailable.

### Example state

| Item | State |
| --- | --- |
| Traffic | **10,000 checks/s peak** |
| Limit rule | **100 per minute, token bucket** |
| Count store | **Shared with 10 ms timeout** |
| Failure mode | **Fail open + alert** |

## Watch the hot keys

```step
diagram:
  type: svg
  alt: "Client (context): Sends requests. Rate limiter (in focus): Rejects over-limit calls. Key = user + route. API servers (context): Serve the business API. Counter store (in focus): Keeps counts with a TTL. Hot key risk. Metrics (added) (in focus): Records rejections. Alert on sudden drops. A single popular user becomes one hot key.. Flow: Rate limiter to Counter store: Count per key. Rate limiter to Metrics: Record outcome."
  caption: One hot key can carry all the traffic; spread it or accept the cost.
  src: diagrams/design-rate-limiter/8.svg
```

The key is `user + route`. One popular user or one popular route becomes a **hot key**: all traffic hits one entry.

- **Spread it:** add a random shard suffix and sum the shards at read time.
- **Or accept it:** one hot key at a few thousand ops/s is fine for Redis.

Send every outcome to **metrics**: rejection rate per route tells you the limit is wrong or an attacker is probing.

| Signal | Action |
| --- | --- |
| Rejections spike on one route | Review the limit or block the caller |
| Check latency rises | Store is saturated; scale or shard |
| Count store down | Fail-open path is active; page on-call |

### Example state

| Item | State |
| --- | --- |
| Traffic | **10,000 checks/s peak** |
| Limit rule | **100 per minute, token bucket** |
| Count store | **Shared, sharded on hot keys** |
| Failure mode | **Fail open + metrics** |

## Close the design

```step
diagram:
  type: svg
  alt: "Client (in focus): Sends requests. Rate limiter (in focus): Rejects over-limit calls. Token bucket Fail open or closed. API servers (in focus): Serve the business API. Counter store (in focus): Keeps counts with a TTL. Atomic per key. Metrics (in focus): Records rejections. Alert on sudden drops. Flow: Client to Rate limiter: Send request. Rate limiter to API servers: Allow to the API. Rate limiter to Counter store: Count the call. Rate limiter to Metrics: Record outcome."
  caption: "The finished design: check early, count centrally, watch the result."
  src: diagrams/design-rate-limiter/9.svg
```

The finished path:

1. The client sends a request.
2. The limiter reads the token bucket from the shared store.
3. Tokens left → forward to the API. No token → **429** with `Retry-After`.
4. Every outcome goes to metrics.

**Tradeoffs this design accepts:**

| Choice | Cost |
| --- | --- |
| Token bucket over fixed window | Two values per key instead of one |
| Shared store over local counts | About 1 ms per check |
| Fail open when the store is down | Limits are lost during the outage |

**Extend it:** add per-IP limits, a global limit across regions, or a second bucket for burst allowance.

### Example state

| Item | State |
| --- | --- |
| Traffic | **10,000 checks/s peak** |
| Limit rule | **100 per minute, token bucket** |
| Count store | **Shared, sharded on hot keys** |
| Failure mode | **Fail open + metrics** |
