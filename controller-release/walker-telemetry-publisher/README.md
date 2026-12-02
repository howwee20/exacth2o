# Walker Pi 5 sensing-only observer

This service publishes Walker’s 96 configured probes to the research portal.
The running controller owns sensor acquisition. When it is stopped, the observer can collect readings directly.

## Fixed capability boundary

The observer can:

- check the existing cron service's in-memory state through `GET /v1/state`;
- while `RUNNING`, read stored measurements through the internal `GET /v1/readings` API and retain their capture times
- while `STOPPED`, request measurements through the fixed internal `GET /v1/sensors` route
- map the two verified 48-sensor boards to the immutable 96-sensor catalog;
- apply the already-evidenced Walker calibration polynomial;
- append fixed-identity observations to the authenticated Supabase receiver;
- persist an idempotent cursor and exact pending outbox in its dedicated volume.

The observer has no database connection, controller token, Supabase
service-role key, browser endpoint, inbound port, hardware device, Linux
capability, target, schedule, pairing mutation, sensor initialization, board
configuration, or irrigation route. It runs non-root with a read-only root
filesystem and pauses before the next sensor request while the controller is starting, resetting or reporting an error.

## Sampling and crash safety

While running, the publisher polls the recording log every heartbeat. The local reading ID advances with the acknowledged batch, including after a restart.

While stopped, the 96 positions are read as two boards in parallel, one sensor per board at a
time. A full scan takes approximately four minutes and starts every ten
minutes. Successful pairs are published immediately, so the graph begins
updating before a full scan finishes.

Before every append, the exact readings and next cursor are durably saved as a
pending outbox. If the process stops after receiver acknowledgement but before
the cursor save, it replays the identical event IDs and values instead of
remeasuring under an already-used ID.

The preserved archive boundary is source cursor `1518645`. The observer never
backfills the prior drought-for-harvest experiment into the rolling 72-hour
view.
