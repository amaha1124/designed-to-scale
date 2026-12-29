---
title: "Design a Notification Service"
summary: "Deliver notices at scale: filter by preference, queue by priority, and retry until a channel succeeds."
data:
  original: true
---

## Define the contract

```step
diagram:
  type: svg
  alt: "App (in focus): Sends notices. Notification API (in focus): Accepts send requests. Delivery path undecided.. Flow: App to Notification API: Send notice. Notification API to App: Accepted."
  caption: An app sends a notice; how it reaches the user is not chosen yet.
  src: diagrams/design-notifications/1.svg
```

An app asks us to notify a user; the user receives it on some channel.

- **Accept fast**: ack within 200 ms, deliver later.
- Support **push, email, and SMS** behind one API.
- A notice is **at-least-once**: duplicates are better than silence.

**Priority:** Accept and queue reliably. Delivery speed per channel comes second.

> **Assumption.** The sender names the user and channel; template rendering is out of scope.

### Example state

| Item | State |
| --- | --- |
| Traffic | Estimate next |
| Queue | Undecided |
| Channels | Undecided |
| Failure handling | Undecided |

## Estimate the load

```step
diagram:
  type: svg
  alt: "App (in focus): Sends notices. Notification API (in focus): Accepts send requests. A burst can be 10 times the average.. Flow: App to Notification API: Estimate traffic."
  caption: The estimate sets send volume and how long retries may take.
  src: diagrams/design-notifications/2.svg
```

Assume **100 million notices/day** across all channels.

| Quantity | Estimate |
| --- | --- |
| Average rate | 100M ÷ 86,400 ≈ **1,160/s** |
| Peak (5×) | **5,800/s** |
| Queue retention | 24 h of backlog ≈ **100 million messages** |
| Notice size | About 500 B → **50 GB** if fully buffered |

The queue must absorb **bursts 10× the average** without dropping notices.

### Example state

| Item | State |
| --- | --- |
| Traffic | **5,800/s peak** |
| Queue | Undecided |
| Channels | Undecided |
| Failure handling | Undecided |

## Accept fast, queue the rest

```step
diagram:
  type: svg
  alt: "App (in focus): Sends notices. Notification API (in focus): Accepts send requests. Priority queue (added) (in focus): Holds pending notices. Urgent before bulk. Flow: App to Notification API: Send notice. Notification API to Priority queue: Enqueue."
  caption: Accept fast, then do the slow delivery work from a queue.
  src: diagrams/design-notifications/3.svg
```

Never deliver inside the API request. Providers are **slow and rate limited**.

- The API validates, then **enqueues**: one message per notice.
- The response is "accepted", not "delivered".
- A **priority** field orders the queue: urgent (security codes) before bulk (marketing).

| Choice | Effect |
| --- | --- |
| Deliver in request | One slow provider stalls every caller |
| Enqueue first | The API answers in milliseconds regardless of providers |

> **Note.** "Accepted" means the notice is durable in the queue.

### Example state

| Item | State |
| --- | --- |
| Traffic | **5,800/s peak** |
| Queue | **Priority, durable** |
| Channels | Undecided |
| Failure handling | Undecided |

## Deliver with workers

```step
diagram:
  type: svg
  alt: "App (context): Sends notices. Notification API (in focus): Accepts send requests. Priority queue (in focus): Holds pending notices. Urgent before bulk. Workers (added) (in focus): Deliver in parallel. Scale with backlog. Flow: Priority queue to Workers: Pull highest. Workers to Notification API: Mark sent."
  caption: Workers pull from the queue so one slow channel cannot block the rest.
  src: diagrams/design-notifications/4.svg
```

**Workers** pull from the queue and call providers in parallel.

- Worker count scales with **backlog depth**, not request rate.
- One worker handles one notice at a time; a slow provider only slows its own worker.
- After a successful send, the worker **marks the notice sent** (idempotently).

| Quantity | Estimate |
| --- | --- |
| Provider call | 200–800 ms each |
| Workers at peak | 5,800/s × 0.5 s ≈ **2,900 concurrent calls** → thousands of workers |
| Parallelism | Partitions or competing consumers; no worker owns a message |

> **Assumption.** At-least-once delivery: a crash between send and ack can duplicate a notice.

### Example state

| Item | State |
| --- | --- |
| Traffic | **5,800/s peak** |
| Queue | **Priority, durable** |
| Channels | **Worker pool** |
| Failure handling | Undecided |

## One provider per channel

```step
diagram:
  type: svg
  alt: "App (context): Sends notices. Notification API (context): Accepts send requests. Priority queue (in focus): Holds pending notices. Urgent before bulk. Workers (in focus): Deliver in parallel. Scale with backlog. Email provider (added) (in focus): Sends email. Rate limited. Push provider (added) (in focus): Sends push. Device tokens. SMS provider (added) (in focus): Sends texts. Most expensive. A provider outage affects one channel only.. Flow: Workers to Email provider: Email notice. Workers to Push provider: Push notice. Workers to SMS provider: SMS notice."
  caption: Each channel has its own provider; the worker picks one per notice.
  src: diagrams/design-notifications/5.svg
```

Each channel has its own provider with its own limits.

| Channel | Provider traits |
| --- | --- |
| Push | Cheap, instant, needs device tokens |
| Email | Cheap, seconds of delay, bounce handling |
| SMS | **Expensive**, high delivery trust, strict rate limits |

- The worker picks the provider from the **channel field**.
- Wrap each provider behind one interface: `send(to, body) → ok | retryable | dead`.
- **Circuit breaker** per provider: stop calling it while it is clearly down.

> **Note.** Rate limits are per provider account: track usage and slow down before the provider rejects.

### Example state

| Item | State |
| --- | --- |
| Traffic | **5,800/s peak** |
| Queue | **Priority, durable** |
| Channels | **Workers + per-channel providers** |
| Failure handling | Undecided |

## Retry, then park

```step
diagram:
  type: svg
  alt: "App (context): Sends notices. Notification API (context): Accepts send requests. Priority queue (in focus): Holds pending notices. Urgent before bulk. Workers (in focus): Deliver in parallel. Retry 5 times Backoff doubles. Email provider (in focus): Sends email. Rate limited. Push provider (in focus): Sends push. Device tokens. SMS provider (in focus): Sends texts. Most expensive. Dead letter queue (added) (in focus): Parks failed sends. Reviewed, not retried. A notice stops retrying after the limit is reached.. Flow: Workers to Dead letter queue: After 5 failures. Dead letter queue to Workers: Replay later."
  caption: Failed sends retry with backoff; what still fails parks in a dead letter queue.
  src: diagrams/design-notifications/6.svg
```

Providers fail. The retry policy decides how long we try.

1. `retryable` answer → requeue with **backoff**: 1 s, 2 s, 4 s, … up to 5 attempts.
2. `dead` answer (bad token, invalid address) → **no retry**; park it.
3. Still failing after 5 attempts → move to the **dead letter queue** (DLQ).

| Outcome | Path |
| --- | --- |
| Sent | Mark done |
| Retryable | Back to the queue, later |
| Permanent failure | DLQ, for a human or a fix-and-replay job |

> **Note.** The DLQ is not a trash can: it is reviewed. A full DLQ alerts on-call.

### Example state

| Item | State |
| --- | --- |
| Traffic | **5,800/s peak** |
| Queue | **Priority, durable** |
| Channels | **Workers + per-channel providers** |
| Failure handling | **Backoff ×5, then DLQ** |

## Filter before the queue

```step
diagram:
  type: svg
  alt: "App (context): Sends notices. Notification API (in focus): Accepts send requests. Priority queue (context): Holds pending notices. Urgent before bulk. Workers (context): Deliver in parallel. Retry 5 times Backoff doubles. Email provider (context): Sends email. Rate limited. Push provider (context): Sends push. Device tokens. SMS provider (context): Sends texts. Most expensive. Dead letter queue (context): Parks failed sends. Reviewed, not retried. Preferences (added) (in focus): Mutes and quiet hours. Checked before queue. A muted user receives nothing, whatever the app asks.. Flow: Notification API to Preferences: Look up prefs. Preferences to Notification API: Allowed channels."
  caption: Preferences and quiet hours filter the notice before it is ever queued.
  src: diagrams/design-notifications/7.svg
```

The cheapest send is the one never made. Check **preferences** at the API:

- Muted channels are **dropped** before enqueue (except security notices).
- **Quiet hours**: hold non-urgent notices until morning.
- Frequency caps: "no more than 3 marketing notices/day".

| Check | Result |
| --- | --- |
| Channel muted | Drop, record the reason |
| Quiet hours, not urgent | Hold until the window opens |
| Over the daily cap | Drop or defer to tomorrow |

> **Assumption.** Security and transactional notices ignore mutes and quiet hours.

### Example state

| Item | State |
| --- | --- |
| Traffic | **5,800/s peak** |
| Queue | **Filtered, priority, durable** |
| Channels | **Workers + per-channel providers** |
| Failure handling | **Backoff ×5, then DLQ** |

## Ride out a provider outage

```step
diagram:
  type: svg
  alt: "App (context): Sends notices. Notification API (in focus): Accepts send requests. Priority queue (in focus): Holds pending notices. Urgent before bulk. Workers (in focus): Deliver in parallel. Skip dead channels. Email provider (in focus): Sends email. Down: circuit open. Push provider (in focus): Sends push. Device tokens. SMS provider (in focus): Sends texts. Fallback for urgent. Dead letter queue (in focus): Parks failed sends. Reviewed, not retried. Preferences (context): Mutes and quiet hours. Checked before queue. Bulk traffic waits; urgent notices switch channel.. Flow: Workers to Email provider: Circuit open, skip. Workers to SMS provider: Urgent via SMS. Priority queue to Workers: Keep pulling."
  caption: "One provider down: that channel queues, the others keep flowing."
  src: diagrams/design-notifications/8.svg
```

One provider down must not become a system-wide failure.

| Failure | Response |
| --- | --- |
| Push provider down | Circuit opens; push notices **queue**; email keeps flowing |
| Urgent notice, preferred channel down | **Fall back**: urgent → SMS if the user allows it |
| Whole queue backed up | Workers scale up; the API still accepts; bulk waits |
| DLQ growing | Alert: something is permanently failing at volume |

- A circuit breaker **stops the bleeding**: no point hammering a dead provider.
- Queued notices carry their **age**: over 1 hour old and urgent → escalate.

> **Assumption.** Fallbacks are per notice priority; marketing never falls back to SMS.

### Example state

| Item | State |
| --- | --- |
| Traffic | **5,800/s peak** |
| Queue | **Filtered, priority, durable** |
| Channels | **Workers, breakers, fallbacks** |
| Failure handling | **Backoff ×5, DLQ, escalation** |

## Close the design

```step
diagram:
  type: svg
  alt: "App (in focus): Sends notices. Notification API (in focus): Accepts send requests. Priority queue (in focus): Holds pending notices. Urgent before bulk. Workers (in focus): Deliver in parallel. Retry 5 times Backoff doubles. Email provider (in focus): Sends email. Rate limited. Push provider (in focus): Sends push. Device tokens. SMS provider (in focus): Sends texts. Most expensive. Dead letter queue (in focus): Parks failed sends. Reviewed, not retried. Preferences (in focus): Mutes and quiet hours. Checked before queue. Flow: App to Notification API: Send notice. Notification API to Preferences: Check prefs. Notification API to Priority queue: Enqueue. Priority queue to Workers: Pull highest. Workers to Push provider: Push notice. Workers to Dead letter queue: After 5 failures."
  caption: "The finished design: filter, queue, deliver, retry, and park what fails."
  src: diagrams/design-notifications/9.svg
```

The finished path:

1. The app sends a notice; the API checks preferences and accepts.
2. The notice lands in a **priority queue**, durable.
3. Workers pull, pick the channel's provider, and send.
4. Failures retry with backoff ×5, then park in the **DLQ**.
5. A provider outage opens its circuit; urgent notices fall back to another channel.

**Tradeoffs this design accepts:**

| Choice | Cost |
| --- | --- |
| At-least-once | Occasional duplicate notice |
| Accept ≠ deliver | The app cannot know instant delivery; it polls or subscribes |
| Drop muted at the API | The sender gets "accepted" even when the user will not see it |

**Extend it:** per-tenant rate limits, delivery receipts from providers, or a template service.

### Example state

| Item | State |
| --- | --- |
| Traffic | **5,800/s peak** |
| Queue | **Filtered, priority, durable** |
| Channels | **Workers, breakers, fallbacks** |
| Failure handling | **Backoff ×5, DLQ, escalation** |
