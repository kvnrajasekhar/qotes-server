# Phase 5: single-instance release evidence

Status: local verification checks are complete (restore verification from saved
`8f0d3bfc6dc2` artifacts, full Jest suite with disposable MongoDB and Redis,
`typecheck`, `lint`, `build`, and compatible dependency security fixes).
**No production release or capacity sign-off**: local benchmark stages did not
establish supported production capacity, and staging, hosting backup, audit
major-upgrade/mitigation, and frontend cookie gates remain open.

Phase 5 distinguishes reproducible local evidence from permission to release or a
Render capacity promise. The supported production capacity remains unset until
the workload is measured on representative staging resources and passes a longer
soak with headroom. A healthy `/ready` does not prove worker progress, usable
backups, real email delivery or a deployed frontend's cookie flow.

## Reproduce the isolated local checks

Start Docker Desktop, then run from the project root:

```powershell
npm run phase5:local
```

The runner builds the current production Dockerfile, creates its own MongoDB 8
replica set and persistent Redis 7 instance, and starts one API and one notification
worker. It never accepts an arbitrary server URL or database URI. Ports are
published on loopback only. Unique resource names and ownership labels isolate
cleanup; existing containers, databases, images and the live Render API are not
test targets. Base/build images may remain cached after container/volume cleanup.
Ctrl+C requests cancellation and cleanup. If the terminal/process is forcibly
killed, inspect only resources bearing that run's `qotes.phase5.run` label before
removing them; do not use global prune or delete unrelated Docker resources.

The fixture has 1,000 synthetic accounts, 4,000 quotes (1,600 belonging to one
account), 2,125 comments, 960 existing reactions on a popular quote and 1,038
follow edges. Forty authenticated virtual accounts exercise global/following
feeds, literal search, posting, reactions, comments and idempotent follows.
Simulated proxy IPs preserve route throttling without treating all virtual users
as one household. This does not measure public ingress/TLS or real NAT behavior.
The local HTTP driver closes each connection to avoid reusing stale sockets through
Docker Desktop's port forwarding. Connection setup cost is included; persistent
client connections are not benchmarked. The container preload is snapshotted per
run, and the report records whether the source changed while checks were running.

The API is limited to one CPU/512 MiB, the worker to one CPU/256 MiB, MongoDB to
one CPU/768 MiB and Redis to half a CPU/128 MiB. Actual image IDs, Node versions,
host resources, source fingerprint and dirty worktree status accompany results.
The mail preload is mounted only into these containers and accepts only synthetic
`@example.test` recipients. Its five-second Brevo stub measures job processing and
acceptance, not actual inbox delivery or provider capacity. No credentials, access
tokens, password-reset links or mail payloads belong in the tracked summary.

Before measuring traffic, the fixture waits for every registered API/worker model's
index initialization to finish. Cold index construction is recorded separately;
`/ready` alone does not establish that indexes have finished building.

Three open-loop stages offer 2, 5 and 10 requests/second for 15 seconds each.
`--seconds=60` increases each stage to one minute; allowed values are 5–60.
The runner caps concurrency at 12, includes the whole scheduled interval in
throughput, and counts missed/dropped arrivals rather than hiding saturation.
It records p50/p95/p99, status/error rates, per-operation results, API/worker CPU,
RSS, event-loop utilization, queue age/counts and independent database counter
checks. A provisional local screen requires p95 <=750 ms, p99 <=1,500 ms,
errors <=1%, no dropped arrivals, API mean CPU <80%, memory <90% of its limit,
waiting age <5 seconds, resource samples and correct counters. Half the highest
passing offered rate is a **candidate for longer testing**, not supported capacity.

## Recovery and restore evidence

After traffic, the runner exercises:

- Redis stop/restart: readiness becomes unavailable, reconnects, and an
  acknowledged recovery job remains present with every-second AOF/no-eviction storage.
  This graceful restart does not prove zero loss after abrupt Redis/storage failure;
  the configured AOF profile has an approximately one-second loss window.
- Worker SIGKILL/restart: a genuinely active job is recovered after its normal
  stalled-lock interval and reaches the stub provider. Delivery is at least once.
- Worker SIGTERM: active recovery work drains before exit. A timeout/SIGKILL or
  OOM is a failed shutdown result.
- API SIGTERM/restart: durable deletion resumes from a checkpoint; nested echoes
  stay unavailable and final counters/cleanup agree.
- MongoDB stop/restart: readiness fails closed and authenticated reads recover.
- Quiesced backup: stop application writers, use `mongodump` and Redis RDB, restore
  into **fresh** containers, compare logical data fingerprints and counters, then
  verify that the restored API can use the restored session/data.
  Redis comparisons preserve values/types/expiry times of surviving keys and allow
  keys whose TTL naturally elapsed during the restore to disappear.
- The full Jest suite with `TEST_MONGO_URI` and `TEST_REDIS_URL` pointed at these
  disposable dependencies, including previously optional transaction tests.

Quiescence is part of this restore method. Independent live MongoDB/Redis backups
are not an atomic cross-store snapshot. This local drill does not validate Render,
Atlas or Redis-provider backup retention, point-in-time recovery, encryption,
operator access, offsite storage, recovery time or recovery point objectives.

Raw reports, synthetic backups and diagnostic logs are kept beneath ignored
`docs/operations/phase5/<run>/`. They are also excluded from Docker contexts.
Keep a sanitized result summary here; do not force-add operational files to Git.
A failed or interrupted run is evidence of that failure, never a passing release.
The command exits unsuccessfully if a local benchmark screen or recovery check fails;
inspect the report to distinguish an unmet latency target from an execution failure.

## Release gates

The production dependency audit from run `8f0d3bfc6dc2` initially reported 16
affected package entries (13 moderate, 3 critical). Compatible non-major updates
were applied in `package.json` / `package-lock.json`:

- `@nestjs/common` `10.4.15` -> `10.4.22` (resolves `GHSA-cj7v-w2c7-cp7c`)
- `@nestjs/platform-express` override `"express": "^4.22.3"` updating nested
  `express` `4.22.1` -> `4.22.3` and `qs` `6.14.3` -> `6.16.3` (resolves
  `GHSA-q8mj-m7cp-5q26`, `GHSA-x5fp-wj9c-mxmx`, `GHSA-4mjr-xmp4-gh2g`, and
  `GHSA-6pq8-jhm2-2vcw`)
- `semver` `7.8.5` -> `7.8.6` (resolves `GHSA-rfgr-cjwv-66j6`)

Re-running `npm audit --omit=dev --json` after these updates reports **15 affected
package entries (12 moderate, 3 critical)** across 284 production dependencies
(`@nestjs/common@10.4.22` pulls in `file-type@20.4.1`, which adds 1 moderate
entry for NestJS `FileTypeValidator`; avatar uploads use `validateAvatar` in
`src/infrastructure/media/avatar-upload.ts` rather than `file-type`).

The remaining advisories require major upgrades that were intentionally not
applied without explicit approval:

- **`mongodb` (`6.20.0`) / `mongoose` (`8.24.12`) / `@nestjs/mongoose` (`10.1.0`)**
  -> `mongoose@9.13.6` + `@nestjs/mongoose@12.0.2`:
  - [SRV validation advisory](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c)
    (critical): applies to `mongodb+srv://` connections; mitigate in the
    meantime by configuring a standard non-SRV `mongodb://` replica-set URI.
  - [Timeout advisory](https://github.com/advisories/GHSA-77w5-j825-v4qm)
    (high): depends on the experimental `timeoutMS` option, which the
    application does not set.
  - [OIDC advisory](https://github.com/advisories/GHSA-c5cf-gf4q-92vj)
    (moderate): applies to `MONGODB-OIDC` authentication, which is not used.
- **`@nestjs/core` (`10.4.22`) -> `12.7.2`** (also flagged across
  `@nestjs/platform-express`, `@nestjs/websockets`, `@nestjs/throttler`,
  `@nestjs/bull`, `@nestjs/bull-shared`, and `@nestjs/common` via `file-type`):
  NestJS v12 major framework upgrade (`GHSA-36xv-jgw5-4q75`, moderate).
- **`bullmq` (`2.4.0`) -> `6.7.15` and `@nestjs/bull` (`10.2.3`) -> `12.0.2`**:
  transitive `glob` (`GHSA-c6wh-w8c3-cv3g`, moderate) and `uuid`
  (`GHSA-w5hq-g745-h8pq`, moderate, v3/v5/v6 buffer bounds).

Repeat `npm audit --omit=dev --json` against the final lockfile and either approve
the major upgrades or document the non-SRV and configuration mitigations before
release.

Remaining deployment and release gates (staging details unavailable locally):

1. **Staging capacity and soak**: record the isolated staging URL, API/worker/DB/Redis
   CPU and memory plans, data volume, dependency distance, worker availability,
   and Redis persistence/no-eviction settings. Repeat representative stepped traffic
   and soak the candidate for at least 30 minutes with the real deployment's limits
   before setting a supported capacity target. Record errors, tail latency, CPU/RSS,
   queue/deletion age, transaction conflicts and correctness with headroom. A stage
   dominated by 429s establishes a rate-limit boundary, not backend throughput.
2. **Hosting backup and provider checks**: exercise provider-backed Render / MongoDB /
   Redis backup retention, point-in-time recovery, encryption, operator restore drill
   with named ownership and agreed RTO/RPO, and real Brevo inbox delivery.
3. **Deferred frontend cookie verification**: deploy the frontend and verify HTTPS
   `CORS_ORIGINS`, `WEB_AUTH_COOKIE_MODE`, and browser cookie login/refresh/logout
   behavior end-to-end.
4. **Coordinated deployment & audit sign-off**: keep required MongoDB indexes and
   all API/worker revisions coordinated, and sign off on dependency audit
   mitigations or major upgrades. Multiple API instances and cross-process socket
   fan-out remain Phase 6.

## Observed results

The clean production image exposed a startup bug: disabled Kafka still required
broker credentials and a CA during module import. The configuration now defers
those requirements until Kafka is enabled; enabled configuration still fails
closed, and explicit connection attempts while disabled are rejected.

The first mixed-traffic run overlapped cold index builds and timed out on writes.
It is diagnostic evidence, not a steady-state capacity baseline. Further setup
checks verified that Docker reassigns an automatically allocated host port on
restart. The runner now pins free loopback ports, warms the worker's lazy MongoDB
connection, waits for model indexes, and accepts Nest's normal SIGTERM exit 143
while rejecting forced kills, OOMs and application failures.

The indexed local run `8f0d3bfc6dc2` on 2026-12-17 used Node 22.24.0 in the actual
production image. The Docker VM had eight CPUs and about 7.7 GiB RAM; each service
was restricted to the limits above. Cold readiness took 2.7 seconds after both
containers started, index initialization took 38.7 seconds, and all
nine warm-up operations passed. Each traffic stage offered requests for 15 seconds;
completion time includes waiting for the requests that remained in flight.

| Offered requests/s | Completed | Errors | Dropped | p95 ms  | p99 ms  | Provisional screen |
| ------------------ | --------- | ------ | ------- | ------- | ------- | ------------------ |
| 2                  | 30        | 0      | 0       | 907.26  | 1232.77 | Fail               |
| 5                  | 75        | 0      | 0       | 1534.68 | 1728.21 | Fail               |
| 10                 | 150       | 0      | 0       | 1906.65 | 3209.21 | Fail               |

All three independent counter checks passed. Sampled API RSS peaked at about
140 MiB, worker RSS at 112 MiB, and highest stage-average API CPU was 56.53% of one
core. RSS peaks are sampling results, not continuous maximum measurements. Each
stage observed a synthetic email acceptance with no failed jobs or sampled waiting
backlog. This is not a sustained worker-capacity test.

No rate passed the provisional latency screen in this run. One earlier 2 requests/s
stage passed, but that result was not repeated; neither it nor its half-rate is a
verified supported target. Earlier cold initialization also took about five minutes,
and one cold-start attempt exceeded its fixture deadline before eventually starting.
The fixture now allows up to ten minutes for cold startup, records its duration,
and retains the original traffic/fault deadlines. These host variations reinforce
the need for isolated representative staging. Aggregate throughput alone would
conceal tail-latency failure. Profile dependency I/O and hot-quote contention there
before proposing performance changes.

The API closes manually attached Socket.IO before HTTP disposal and closes
the unmanaged notification queue, optional Kafka producer, shared MongoDB connections
and Redis client during final shutdown. Deletion work still drains through its
existing module-destroy hook. Cleanup attempts all dependencies and surfaces errors.

In this run the recovery job survived Redis restart and worker SIGKILL/restart;
stalled recovery took 126.7 seconds using production lock settings. Worker SIGTERM
drained active work and exited 0 in 7.7 seconds. API SIGTERM exited 0 in 975 ms
without OOM; after restart the dependent echo returned 404, the deletion backlog
drained to zero and counters matched. MongoDB outage readiness/reconnect and an
authenticated read also passed.

The quiesced MongoDB dump and Redis snapshot from run `8f0d3bfc6dc2` failed
during `mongorestore` index creation because `scripts/phase5-local.cjs` enforced
a 300-second timeout on non-build Docker commands; restoring the saved archive on
the 1-CPU / 768 MiB container took 354,460 ms. The script now uses a 900-second
timeout for `mongorestore`.

Completing the unfinished restore verification against disposable `mongo:8.0`
and `redis:7.4` containers using the saved `8f0d3bfc6dc2` artifacts established:

- `mongorestore --archive=/backup/mongo.archive.gz --gzip --stopOnError` exited 0
  in 354,460 ms, restoring `9,360` documents with `0` failures across all 16
  collections (`users: 1000`, `quotes: 4028`, `comments: 2029`, `follows: 1066`,
  `reactions: 978`, `deletionjobs: 128`, `notifications: 73`, `reactiontoggles: 58`,
  and 8 empty schema collections).
- All `101` indexes were restored across the 16 collections.
- `correctness()` passed with `0` mismatches across all `4,028` quotes and `1,000`
  users; `pendingDeletionJobs` was `0`, and the deleted nested echo returned HTTP `404`.
- Restoring `8f0d3bfc6dc2/redis.rdb` preserved `49` keys: `40`
  `qotes:auth:{<userId>}:session` keys matching all 40 non-banned virtual actor
  accounts with preserved ~7-day PTTLs (`602,666,151–602,670,238 ms`), plus `9`
  persistent BullMQ keys (`pttlMs: -1`).
- Starting `qotes-p5-8f0d3bfc6dc2-image` against the restored MongoDB and Redis
  containers accepted a JWT carrying a restored Redis `sid` and restored
  `credentialVersion` (`cv: 0`) with HTTP `200` on `GET /feed/following?limit=2`
  (2 quotes) and `GET /user/profile/me` (`bench_8f0d3bfc6dc2_0`), and rejected a
  mismatched `sid` with HTTP `401` (`Access token has been revoked`). Because the
  ephemeral `JWT_SECRET` from `8f0d3bfc6dc2` was not persisted, this check signed
  the token with the restored API's `JWT_SECRET` while reusing the exact `sid`
  stored in restored Redis.

Running the full Jest suite against disposable `mongo:8.0` (`TEST_MONGO_URI`)
and `redis:7.4` (`TEST_REDIS_URL`) initially failed in
`src/modules/deletion/deletion.integration.spec.ts` because sequential
`createCollection()`/`createIndexes()` across 15 schemas exceeded the 30-second
`beforeAll` hook timeout on the 1-CPU container. Parallelizing collection/index
creation in `beforeAll` with a 180-second timeout resolved this. After all
Phase 5 and compatible dependency updates, `npm test` with `TEST_MONGO_URI` and
`TEST_REDIS_URL` passed all **40 suites / 193 tests** (`0` skipped), and
`npm run typecheck`, `npm run lint` (0 errors, 52 existing warnings), and
`npm run build` passed. All disposable verification containers and networks were
removed afterward. Production capacity and release approval remain unset.
