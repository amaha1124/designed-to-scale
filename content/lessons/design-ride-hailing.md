---
title: "Design a Ride Hailing Service"
summary: "Match riders with nearby drivers: stream positions, index them by area, and price the trip."
data:
  original: true
---

## Define the contract

```step
diagram:
  type: svg
  alt: "Rider app (in focus): Requests a ride. Ride API (in focus): Takes ride requests. Matching design undecided.. Flow: Rider app to Ride API: Request a ride. Ride API to Rider app: Offer or wait."
  caption: A rider asks for a ride; how drivers are found is not chosen yet.
  src: diagrams/design-ride-hailing/1.svg
```

A rider requests a ride and gets an offer or a wait message.

- Accept a request with pickup location and time.
- Answer within **5 seconds**: a driver offer or "no cars nearby".
- A driver can be on **one trip at a time**.

**Priority:** A fast, honest offer beats a perfect match.

> **Assumption.** Payment happens after the trip. This design covers matching only.

### Example state

| Item | State |
| --- | --- |
| Traffic | Estimate next |
| Driver location | Undecided |
| Matching | Undecided |
| Pricing | Undecided |

## Estimate the load

```step
diagram:
  type: svg
  alt: "Rider app (in focus): Requests a ride. Ride API (in focus): Takes ride requests. 125,000 driver positions per second.. Flow: Rider app to Ride API: Estimate traffic."
  caption: The estimate sets request volume and how often drivers report position.
  src: diagrams/design-ride-hailing/2.svg
```

Assume **1 million ride requests/day** and **500,000 drivers online** at peak.

| Quantity | Estimate |
| --- | --- |
| Ride requests | 1M ÷ 86,400 ≈ **12/s**, ×5 peak ≈ **60/s** |
| Driver positions | 500,000 ÷ 4 s = **125,000/s** |
| Position size | About 50 B → **6 MB/s** of position data |
| Index size | 500,000 drivers × 100 B = **50 MB** live |

Positions dominate: **2,000× the ride traffic**. They must not share the path with ride requests.

### Example state

| Item | State |
| --- | --- |
| Traffic | **60 ride requests/s peak** |
| Driver location | **125,000 positions/s** |
| Matching | Undecided |
| Pricing | Undecided |

## Own the ride with a trip service

```step
diagram:
  type: svg
  alt: "Rider app (in focus): Requests a ride. Ride API (in focus): Takes ride requests. Trip service (added) (in focus): Owns the ride state. Requested to completed. Flow: Rider app to Ride API: Request a ride. Ride API to Trip service: Create trip."
  caption: A trip service owns the ride from request to drop-off.
  src: diagrams/design-ride-hailing/3.svg
```

Give each ride a **trip** with an explicit state machine:

`requested → matching → offered → accepted → in_progress → completed`

- The trip service is the only writer of trip state.
- The API stays thin: authenticate, validate, forward.
- Retries with the same request ID return the same trip.

> **Note.** One writer per trip removes races between accept and cancel.

### Example state

| Item | State |
| --- | --- |
| Traffic | **60 ride requests/s peak** |
| Driver location | **125,000 positions/s** |
| Matching | **Trip state machine** |
| Pricing | Undecided |

## Stream driver positions

```step
diagram:
  type: svg
  alt: "Rider app (context): Requests a ride. Ride API (in focus): Takes ride requests. Trip service (in focus): Owns the ride state. Requested to completed. Driver app (added) (in focus): Reports position. Every 4 seconds. Location stream (added) (in focus): Append-only log. Keyed by driver ID. One position every four seconds per driver.. Flow: Driver app to Location stream: Send position."
  caption: Drivers report position into a stream the rest of the system can read.
  src: diagrams/design-ride-hailing/4.svg
```

The driver app sends position every **4 seconds** into an append-only **stream** (Kafka).

- Partition by **driver ID**: one driver's history stays in order.
- Consumers: geo index, matching, trip tracking.
- Keep **24 hours** of raw positions for rebuilds.

| Quantity | Estimate |
| --- | --- |
| Stream rate | **125,000 messages/s** |
| Retention | 125,000 × 86,400 × 24 × 50 B ≈ **13 TB** |
| Partitions | 125,000 ÷ 10,000 per partition ≈ **16 partitions** |

> **Assumption.** A position older than 30 seconds is stale and not matchable.

### Example state

| Item | State |
| --- | --- |
| Traffic | **60 ride requests/s peak** |
| Driver location | **Stream, 125,000/s** |
| Matching | **Trip state machine** |
| Pricing | Undecided |

## Index drivers by area

```step
diagram:
  type: svg
  alt: "Rider app (context): Requests a ride. Ride API (in focus): Takes ride requests. Trip service (in focus): Owns the ride state. Requested to completed. Driver app (context): Reports position. Every 4 seconds. Location stream (in focus): Append-only log. Keyed by driver ID. Geo index (added) (in focus): Drivers by cell. Geohash or H3. Flow: Location stream to Geo index: Update cell. Ride API to Geo index: Query nearby."
  caption: A geo index groups drivers into cells so a search touches a few neighbors.
  src: diagrams/design-ride-hailing/5.svg
```

A rider asks for cars **near a point**. Scanning 500,000 drivers per request is too slow.

- Split the map into cells with **geohash** or **H3**.
- Store each driver in its current cell; update on every position.
- A search reads the target cell **plus its neighbors** (9 cells typical).

| Quantity | Estimate |
| --- | --- |
| Cells with drivers | About **50,000** at city scale |
| Drivers per busy cell | Tens to hundreds |
| Search cost | **9 cell reads** instead of 500,000 rows |

> **Note.** The index is a cache of the stream. It can always be rebuilt.

### Example state

| Item | State |
| --- | --- |
| Traffic | **60 ride requests/s peak** |
| Driver location | **Stream + geo index** |
| Matching | **Trip state machine** |
| Pricing | Undecided |

## Match and offer

```step
diagram:
  type: svg
  alt: "Rider app (in focus): Requests a ride. Ride API (in focus): Takes ride requests. Trip service (in focus): Owns the ride state. Rank by pickup time. Driver app (context): Reports position. Every 4 seconds. Location stream (context): Append-only log. Keyed by driver ID. Geo index (in focus): Drivers by cell. Geohash or H3. Rank by pickup time, then by rating.. Flow: Geo index to Trip service: Candidate drivers. Trip service to Rider app: Offer the ride."
  caption: Matching ranks the drivers in nearby cells and offers the trip.
  src: diagrams/design-ride-hailing/6.svg
```

Matching runs inside the trip service:

1. Read the nearby cells for the pickup point.
2. Drop **stale** positions (older than 30 s) and drivers already on a trip.
3. **Rank** by pickup ETA, then driver rating.
4. Offer the top driver; wait up to 15 seconds for accept.
5. No accept → offer the next driver.

- Expand the search ring only when the first pass finds nobody.
- Never hold a rider longer than **5 seconds** before answering.

> **Assumption.** One offer at a time; a rejected offer frees the driver immediately.

### Example state

| Item | State |
| --- | --- |
| Traffic | **60 ride requests/s peak** |
| Driver location | **Stream + geo index** |
| Matching | **Rank by ETA, ring search** |
| Pricing | Undecided |

## Price the trip

```step
diagram:
  type: svg
  alt: "Rider app (in focus): Requests a ride. Ride API (context): Takes ride requests. Trip service (in focus): Owns the ride state. Rank by pickup time. Driver app (context): Reports position. Every 4 seconds. Location stream (context): Append-only log. Keyed by driver ID. Geo index (in focus): Drivers by cell. Geohash or H3. Pricing (added) (in focus): Fare and surge. Demand per cell. Surge rises when demand exceeds supply in a cell.. Flow: Trip service to Pricing: Request quote. Pricing to Rider app: Fare estimate."
  caption: Pricing turns the estimate into a fare and applies surge when cars are scarce.
  src: diagrams/design-ride-hailing/7.svg
```

Pricing turns the route estimate into a fare:

- Base fare + distance + time, computed before the offer.
- **Surge**: when open requests exceed available drivers **in a cell**, multiply the fare.
- Show the rider the price before they accept.

| Signal | Action |
| --- | --- |
| Drivers available ≥ requests | Normal price |
| Requests > drivers in cell | Surge multiplier rises |
| Surge above rider's cap | Show "prices are high" instead of a ride |

> **Note.** Surge is per cell, not per city: one busy airport should not double the whole map.

### Example state

| Item | State |
| --- | --- |
| Traffic | **60 ride requests/s peak** |
| Driver location | **Stream + geo index** |
| Matching | **Rank by ETA, ring search** |
| Pricing | **Fare + per-cell surge** |

## Recover from a failed index

```step
diagram:
  type: svg
  alt: "Rider app (in focus): Requests a ride. Ride API (in focus): Takes ride requests. Trip service (in focus): Owns the ride state. Rank by pickup time. Driver app (in focus): Reports position. Every 4 seconds. Location stream (in focus): Append-only log. Rebuilds the index. Geo index (in focus): Drivers by cell. May be unavailable. Pricing (context): Fare and surge. Demand per cell. A region loses its geo index.. Flow: Location stream to Geo index: Rebuild from log. Location stream to Trip service: Scan positions."
  caption: When an index or region fails, matching falls back to raw positions.
  src: diagrams/design-ride-hailing/8.svg
```

The geo index is a **cache**. When it or a whole region fails:

1. Matching falls back to **scanning the raw stream** for the area — slower, but correct.
2. A rebuild consumer **restores cells** from the 24-hour log.
3. Ride requests in the dead region **queue** rather than fail; the rider sees a wait, not an error.

| Failure | Response |
| --- | --- |
| One index node down | Rebuild from stream, route reads to replicas |
| Whole region down | Queue requests, shift drivers to nearby cells |
| Stale positions | Exclude from matching, keep for tracking |

> **Assumption.** Matching degrades to seconds, not minutes; riders wait rather than error.

### Example state

| Item | State |
| --- | --- |
| Traffic | **60 ride requests/s peak** |
| Driver location | **Stream + rebuildable index** |
| Matching | **Rank by ETA, ring search** |
| Pricing | **Fare + per-cell surge** |

## Close the design

```step
diagram:
  type: svg
  alt: "Rider app (in focus): Requests a ride. Ride API (in focus): Takes ride requests. Trip service (in focus): Owns the ride state. Rank by pickup time. Driver app (in focus): Reports position. Every 4 seconds. Location stream (in focus): Append-only log. Keyed by driver ID. Geo index (in focus): Drivers by cell. Geohash or H3. Pricing (in focus): Fare and surge. Demand per cell. Flow: Rider app to Ride API: Request a ride. Ride API to Trip service: Create trip. Driver app to Location stream: Send position. Location stream to Geo index: Update cell. Geo index to Trip service: Candidate drivers. Trip service to Pricing: Quote the fare."
  caption: "The finished design: stream positions, index by cell, match, and price."
  src: diagrams/design-ride-hailing/9.svg
```

The finished path:

1. The rider requests a ride; the API creates a trip.
2. The driver app streams position every 4 seconds into Kafka.
3. The geo index updates cells from the stream.
4. Matching reads nearby cells, ranks by ETA, offers the ride.
5. Pricing quotes fare plus per-cell surge before the offer.
6. On index failure, matching rebuilds or scans the stream.

**Tradeoffs this design accepts:**

| Choice | Cost |
| --- | --- |
| Positions on a separate stream | Two systems to operate, but ride requests stay fast |
| Geo index as a cache | Rebuild time after failure |
| Per-cell surge | More pricing logic, fairer to riders |

**Extend it:** pool matching across regions, add shared rides, or predict demand from history.

### Example state

| Item | State |
| --- | --- |
| Traffic | **60 ride requests/s peak** |
| Driver location | **Stream + rebuildable index** |
| Matching | **Rank by ETA, ring search** |
| Pricing | **Fare + per-cell surge** |
