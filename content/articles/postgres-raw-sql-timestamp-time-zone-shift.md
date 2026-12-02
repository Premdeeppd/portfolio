---
title: "Why My Raw Postgres Query Saved Times Five and a Half Hours Ahead"
slug: "postgres-raw-sql-timestamp-time-zone-shift"
description: "Learn why a raw Postgres query can save the wrong time on some servers, and how to find and fix such queries for any time zone."
featured: false
source: "local"
date: "2026-12-02"
updated: "2026-12-02"
---

If your app saves timestamps in Postgres through an ORM like Prisma, they come out right. Then you write one query in raw SQL. On some machines, that query can save times that are hours off.

It happened to me with a query that stamps rows with the current time. At 18:09 UTC, it saved 23:39 UTC, five and a half hours ahead. That gap is India's offset from UTC. My development database was set to India time. When a time is off by exactly a time zone's offset, the cause is usually a conversion inside Postgres.

By the end, you'll be able to:

- explain why a raw query is right on one server and wrong on another;
- find the queries at risk;
- fix them for any time zone.

# Why Mixing Two Timestamp Types Shifts the Time

Postgres has two timestamp types. `timestamp with time zone`, or `timestamptz`, stores a single moment and keeps it in UTC. Plain `timestamp` (`timestamp without time zone`) stores a clock reading such as 18:09, with no zone ([Date/Time Types](https://www.postgresql.org/docs/current/datatype-datetime.html#DATATYPE-DATETIME-INPUT-TIME-STAMPS)).

Many apps keep UTC in plain `timestamp` columns, as Prisma does by default. In [Prisma 6](https://www.prisma.io/docs/orm/v6/overview/databases/postgresql) and [Prisma 7](https://www.prisma.io/docs/orm/v7/reference/prisma-schema-reference#datetime), a `DateTime` field becomes a `timestamp(3)` column. Prisma reads the stored value back as UTC ([Prisma docs](https://www.prisma.io/docs/cli/configuration#use-a-prisma-orm-7-schema)). Nothing in the column says it holds UTC, so Postgres can't know it.

Trouble starts when one expression mixes the two types. Postgres then converts between them using the session's `TimeZone` setting. A session is one connection to the database. The plain value is "taken or given as timezone local time", meaning the time in the session's zone ([Date/Time Types](https://www.postgresql.org/docs/current/datatype-datetime.html#DATATYPE-DATETIME-INPUT-TIME-STAMPS)).

Saving a `timestamptz` into a `timestamp` column triggers this conversion, and so do comparisons and casts between them. In a UTC session, nothing changes. In a session set to India time (`Asia/Kolkata`), the column gets a time five and a half hours ahead.

`TimeZone` defaults to GMT. But `initdb`, the command that sets up a new Postgres server, writes the machine's own zone into `postgresql.conf` ([TimeZone](https://www.postgresql.org/docs/current/runtime-config-client.html#GUC-TIMEZONE)). So a database created on a laptop set to India time runs its sessions on India time.

Raw queries usually get a `timestamptz` from one of two places. One is `now()` or `CURRENT_TIMESTAMP` ([Date/Time Functions](https://www.postgresql.org/docs/current/functions-datetime.html#FUNCTIONS-DATETIME-TABLE)). The other is a JavaScript `Date` parameter, which some drivers send as a `timestamptz`. Prisma's [raw query docs](https://www.prisma.io/docs/orm/v6/prisma-client/using-raw-sql/raw-queries) don't say which type a `Date` becomes. In my check with Prisma 6, `pg_typeof` reported it as `timestamp with time zone`.

The diagram follows one `Date` through that conversion.

```mermaid
flowchart TD
  A["JS Date: 18:10:31 UTC"] --> B["Sent as timestamptz"]
  B --> C["Saved into timestamp column"]
  C --> D["Converted to India time"]
  D --> E["Stored 23:40:31, read as UTC"]
```

# Five Ways to Stop the Shift

Each fix in the table stops that conversion from moving the time.

| Fix | Works in any zone | Cost |
|---|---|---|
| Database clock in UTC | Yes | Times must come from SQL |
| Convert each parameter | Yes | Every query must remember |
| Pin sessions to UTC | Only where it's set | A missed connection brings it back |
| timestamptz columns | Yes | Existing tables need a migration |
| Typed ORM queries | Yes | Not every query fits |

The first two fixes rely on `AT TIME ZONE`, which converts in either direction ([AT TIME ZONE](https://www.postgresql.org/docs/current/functions-datetime.html#FUNCTIONS-DATETIME-ZONECONVERT)). On a `timestamptz`, it returns the clock reading in the named zone, as a plain `timestamp`. On a plain `timestamp`, it returns the moment that reading stands for. So `NOW() AT TIME ZONE 'UTC'` is the current UTC clock reading. It goes into a UTC column unchanged.

Pinning the session to UTC fixes every query at once. `ALTER ROLE app SET timezone = 'UTC'` makes UTC the default for new sessions of the `app` role (database user). A database can take the same setting ([Setting Parameters](https://www.postgresql.org/docs/current/config-setting.html)). Prisma's connection URL also takes an `options` argument, sent when the connection starts ([Prisma 6 connector](https://www.prisma.io/docs/orm/v6/overview/databases/postgresql)). In my probe, `options=-c%20TimeZone%3DUTC` worked. But a psql shell under another role, a migration tool or a connection pooler can miss the setting and bring the shift back.

Switching to `timestamptz` columns removes the problem. The session's zone then changes only how a value is shown. In Prisma, that's `@db.Timestamptz(3)`. Prisma ORM 8's [data modeling docs](https://www.prisma.io/docs/orm/data-modeling) list `timestamptz(3)` as the column a `DateTime` creates. Older schemas still hold `timestamp(3)`. To convert one, add `USING "col" AT TIME ZONE 'UTC'` to the migration. Without it, Postgres reads every existing value as local time in the migration's session.

# How to Find and Fix the Risky Queries

Start by listing every raw query that writes to a `timestamp` column, or compares a value with one. Look for parameters, `now()`, `CURRENT_TIMESTAMP` and `LOCALTIMESTAMP`. `LOCALTIMESTAMP` is already a plain `timestamp`, but it holds the session's local clock reading.

## Check What Reaches the Database

This script, adapted from the one I ran, sends one `Date` through Prisma. Postgres replies with the session's zone, the parameter's type and value, and the UTC clock. Other drivers can send the same `SELECT`.

```ts
// tz-probe.ts
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const sent = new Date();
  const rows = await prisma.$queryRaw`
    SELECT current_setting('TimeZone')      AS tz,
           pg_typeof(${sent})::text         AS param_type,
           (${sent})::text                  AS param_as_sent,
           (NOW() AT TIME ZONE 'UTC')::text AS utc_wall
  `;
  console.log('sent (UTC):', sent.toISOString(), rows);
}

main().finally(() => prisma.$disconnect());
```

If `tz` isn't UTC, every `now()`, `CURRENT_TIMESTAMP` and `LOCALTIMESTAMP` on your list can shift. So can every `Date` parameter, if `param_type` is `timestamp with time zone`. To see the shift without a driver, run these lines in psql. On my machine, the first column came out five and a half hours ahead of the second.

```sql
-- shift-demo.sql
SET TIME ZONE 'Asia/Kolkata';
SELECT now()::timestamp(3)                      AS what_a_column_gets,
       (now() AT TIME ZONE 'UTC')::timestamp(3) AS utc_wall_clock;
```

## Take the Time From the Database Clock

Rewrite each query so its times come from the database clock in UTC. The query below is adapted from production, with general names. It claims a batch of new rows and stamps each with the current time.

```ts
// claim-notifications.ts
import { Prisma } from '@prisma/client';
import { prisma } from './db';

// Stamps up to `limit` unclaimed rows and returns them. The stamp is the
// database clock in UTC: a JS Date parameter would arrive as timestamptz
// and be stored as the session's local time.
export function claimPending(limit = 100) {
  return prisma.$queryRaw<Array<{ id: bigint; userId: string }>>(Prisma.sql`
    UPDATE "Notification"
    SET "claimedAt" = NOW() AT TIME ZONE 'UTC'
    WHERE id IN (
      SELECT id FROM "Notification"
      WHERE "claimedAt" IS NULL
      ORDER BY id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, "userId"
  `);
}
```

Comparisons need the same care. These filters, adapted from the same codebase, measure each time window from the UTC clock in SQL.

```ts
// audience-filters.ts
import { Prisma } from '@prisma/client';

// The database clock in UTC, as a plain timestamp: the same domain as the columns.
const NOW_UTC = Prisma.sql`(NOW() AT TIME ZONE 'UTC')`;

// Users who opened the app in the last `days` days. Prisma sends a JS integer
// as INT8, and make_interval takes an int, hence the cast.
export function openedWithin(days: number): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "Device" d
    WHERE d."userId" = u.id
      AND d."lastSeenAt" >= ${NOW_UTC} - make_interval(days => ${days}::int)
  )`;
}

// Deliveries in the last week, for a frequency cap.
export const sentThisWeek = Prisma.sql`d."sentAt" >= ${NOW_UTC} - interval '7 days'`;
```

When a time must come from your code, convert it inside the query, as in `WHERE "createdAt" > ${since}::timestamptz AT TIME ZONE 'UTC'`.

## Check the SQL in a Unit Test

The shift happens inside Postgres, so a mocked database can't show it. A unit test can still check the query itself: its SQL text, and a parameter list with no `Date` in it.

```ts
// claim-notifications.spec.ts
import { describe, expect, it, vi } from 'vitest';

const queryRaw = vi.fn(async (_query: unknown) => []);
vi.mock('./db', () => ({ prisma: { $queryRaw: queryRaw } }));
const { claimPending } = await import('./claim-notifications');

describe('claimPending', () => {
  it('stamps rows with the database clock in UTC, not a JS Date', async () => {
    await claimPending(100);

    const query = queryRaw.mock.calls[0]![0] as { sql: string; values: unknown[] };
    expect(query.sql).toContain(`"claimedAt" = NOW() AT TIME ZONE 'UTC'`);
    // The limit is the only parameter, so no Date reaches Postgres.
    expect(query.values).toEqual([100]);
  });
});
```

Then run the real query once in a non-UTC session and compare the stored value with the UTC clock. To get such a session on any machine, add `options=-c%20TimeZone%3DAsia%2FKolkata` to a local Prisma connection URL.

# A Query That Stamped Rows Five and a Half Hours Ahead

Examlo, an exam-prep app, sends push notifications from a background job. The job claims new rows with a raw `UPDATE` like the one above. The query's first version stamped each row's Prisma `DateTime` column with a `Date` parameter.

A test run on the development database at 18:09 UTC stored `2026-12-01T23:39:53.939Z`. The probe, run right after on that database, returned these values.

| Probe column | Value |
|---|---|
| tz | Asia/Kolkata |
| param_type | timestamp with time zone |
| param_as_sent | 2026-12-01 23:40:31.243+05:30 |
| utc_wall | 2026-12-01 18:10:31.281517 |

The parameter held the right moment, 18:10:31 UTC, printed in the session's zone. So the shift came from the conversion into the column. I replaced the parameter with `NOW() AT TIME ZONE 'UTC'`. A run that started at 18:11:09 UTC then stamped `18:11:10.682Z`. All 29 push notification specs passed, with the new SQL checked in a test.

I caught the bug before it shipped. On a server outside UTC, the record of when each push was handled would have been hours off.

The next day, on the same database, Prisma's typed API created a notification at 06:40:47.426Z. The fixed query stamped it at 06:40:49.780Z, about two seconds later.

# Mistakes That Bring the Shift Back

Neither a mocked database nor a test database set to UTC will show the shift.

`SET col = now()` stores the session's local time, and so does a `now()` default on a `timestamp` column. In my migrations, Prisma wrote `@default(now())` as `DEFAULT CURRENT_TIMESTAMP`. Its typed client fills in the value itself, in UTC. So that default only fills rows added another way, such as a raw `INSERT` that leaves the column out, or a row typed into psql.

Comparisons shift their time windows too. With a `Date` parameter, `WHERE "createdAt" > $1` converts one side using the session's zone. In a psql session on India time, a row stamped 30 minutes earlier fell outside a "last hour" filter.

`AT TIME ZONE` converts in both directions, so check which one you get. On a column that already holds UTC, `"createdAt" AT TIME ZONE 'UTC'` returns a `timestamptz` moment, not a UTC clock reading.

And `SET TIME ZONE` lasts only for its own session, so a pooler or a second tool may run your query without it.

# Good Practices

- **Decide what each timestamp column holds.** If it holds UTC, everything saved into it or compared with it should be a UTC `timestamp` too.
- **Convert every Date before it meets a timestamp column.** Stamp rows with `NOW() AT TIME ZONE 'UTC'` instead of passing a `Date`. Convert any time your code must pass with `::timestamptz AT TIME ZONE 'UTC'`.
- **Probe each environment once.** Your code can't tell you the session's zone, because the server and its roles set it.
- **Check the SQL in unit tests.** Assert the SQL text and the parameter list, because no mock reproduces the conversion.
- **Prefer timestamptz for new columns.** A moment stored as a `timestamptz` doesn't depend on any session setting.

If a raw query is right on one machine and off by the zone's offset on another, check the session's time zone. Keep every expression in UTC, or store moments in `timestamptz` columns, and that setting stops mattering. I'm building Examlo, a smarter way to learn, prepare, and crack an examination: https://examlo.app.
