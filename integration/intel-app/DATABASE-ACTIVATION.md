# Platform database activation on Render

The Platform code on the Intel host checks the control database before schema setup and before admitting subsequent Platform work. The website and worker use the same read-only probe. The routes for Intel, CTIS, Pipeline, Outsource, Feasibility and Fundraise do not call it. Preview continues to expose only metadata and connection challenges.

## Before enabling the Platform

- Confirm the target database, working recovery point, log access and retention. Install the trusted pg_trgm extension as an approved migration. Verify that the visible GIN operator class belongs to that extension.
- Confirm that the runtime login can create roles and schemas, cannot bypass row security, and uses the privacy settings in [the check](../../app/server/src/db/activation.ts). Test with a restricted login in a disposable copy. Do not grant the service superuser or modify cluster-wide logging for this purpose. When the provider cannot supply safe settings for this workload, leave preview enabled and arrange isolated database access before cutover.
- Set `PLATFORM_DATABASE_HIGH_WATER_BYTES` on Intel to a positive decimal integer chosen after checking **actual** disk capacity and reservations. It is an absolute ceiling on the size of the whole connected logical database, including existing applications. It does not allocate storage. Leave room for other databases, WAL, temporary files, indexes, backups where applicable and maximum growth between checks. Budget separately for every sold plan. One Business allowance alone is 107374182400 bytes. Do not infer free disk space from this number. Use provider disk alerts and a capacity plan alongside per-organization quotas.
- Validate a synthetic request on a production-equivalent host, including one refusal at the boundary. Confirm the sibling apps, workers, plugin metadata and authentication behavior before and after the rollout. Keep Platform in preview until the launch checks pass.

## Failure behavior

The check uses a read-only transaction with 250 ms lock and two-second statement timeouts. One probe per process or worker lane is shared across concurrent requests. A success lasts at most 30 seconds. A refusal is cached for five seconds. This is a sampled circuit breaker. It cannot stop operations that have already started or enforce a hard limit on physical disk allocations. It can block all Platform requests, including reads, until capacity or configuration recovers. The worker supervisor can retry a refused startup.

Only generic failure messages and a validated request UUID may reach the request error log. The probe never issues ALTER ROLE, ALTER SYSTEM, or persistent SET commands. To stop the Platform independently, disable its shared MCP ingress first, then its web and worker switch. Verify protected routes, worker recovery and the six existing apps. Do not drop a shared extension or restore a shared database as part of a routine application rollback.
