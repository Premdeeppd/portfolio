---
title: "How to Send Push Notifications From Postgres Without a Message Queue"
slug: "push-notifications-from-postgres-without-double-sends"
description: "Learn how to send push notifications from rows already in Postgres, with no separate queue, so that a crash or a second worker never sends one twice."
featured: false
source: "local"
date: "2026-12-02"
updated: "2026-12-02"
---

Many apps keep notifications as rows in Postgres and show them in a list behind a bell icon. Sooner or later, you'll want them on the phone's lock screen too.

The quick way is to call a push service wherever the app saves a notification. A slow push service slows the app's request too. A crash between the database commit and the send loses the push. A retried request can send it twice. A second buzz on someone's phone can't be taken back.

You don't need a message queue to keep the save and the send apart. The table that already holds the notifications can be the queue. In the exam-prep app I'm building, 23 places in the server write notification rows. None of them had to change when I added phone push.

By the end, you'll be able to:

- Turn your notifications table into a push queue that several workers can share.
- Choose on purpose between losing a rare push and sending one twice.
- Pause and retry while the push service is down.
- Send one message to thousands of users so a rerun never sends anyone a second copy.

# Why Your Notifications Table Can Be the Queue

A database change and its message should happen together, or not at all. The [transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html) is a well-known pattern for this. You save the message in the same transaction as the change. A separate process sends it later.

If each notification is written in the same transaction as the change it reports, its row is already the outbox. The sender only sees committed rows, so it can't announce a change that was rolled back.

What's missing is the separate process. Chris Richardson's pattern catalog calls it a [polling publisher](https://microservices.io/patterns/data/polling-publisher.html). Here it's a sweep, a job that runs every few seconds and looks for rows nobody has handled yet. Each run is a tick.

To find those rows, add a claim column: a nullable timestamp called `pushed_at`. New rows start as NULL. The sweep claims a row by stamping it with the current time. The code that writes notifications never has to know that push exists.

## Choose Between Losing a Push and Sending It Twice

The sweep stamps each row and calls the push service. The two steps can't share a transaction, because the push service is outside your database. A crash can happen between them, and their order decides what it costs.

If you stamp first, a crash after the stamp loses the push for good. This is at-most-once delivery: each push goes out once or not at all. If you send first and stamp afterward, a crash after the send leaves the row unstamped. The next sweep sends it again. This is at-least-once delivery: every push goes out, and some go out twice.

Exactly-once delivery needs a receiver that drops repeats. Richardson's outbox write-up expects some messages to go out twice. So it asks consumers to be idempotent, meaning a repeat has no extra effect. A person who already felt their phone buzz can't drop the second buzz.

When an in-app list keeps every notification anyway, a lost push costs little. A repeated push costs the user's trust, so stamp first. The diagram follows one row through that choice.

```mermaid
flowchart TD
  A["Row saved, pushed_at NULL"] --> B["Sweep stamps pushed_at"]
  B --> C["Send to the push service"]
  C --> D{"Did the service answer?"}
  D -->|Yes| E["Done, never sent again"]
  D -->|No| F["Handed back: NULL again"]
```

## Let Several Workers Share the Table

Avoiding repeats also means two sweeps must never take the same row. PostgreSQL's `FOR UPDATE SKIP LOCKED` handles that. `FOR UPDATE` locks the rows a query selects. `SKIP LOCKED` skips rows that another transaction has already locked, instead of waiting for them.

The [PostgreSQL documentation](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE) warns that this gives an inconsistent view of the data, so it doesn't suit general queries. It names the case it does suit: several consumers taking work from a queue-like table. Two sweeps running the same claim at once lock different batches.

# Four Ways to Get the Rows Onto Phones

The table compares four common ways to do this.

| Approach | Extra to run | Delay | Duplicates and loss | Fits when |
|---|---|---|---|---|
| Send inline on write | Nothing | Inside the request | Crash loses, retry repeats | One writer, push optional |
| Job queue or broker | Redis, SQS or Kafka | Near zero | Set by acks and retries | You already run one |
| Polled table (this post) | Nothing | Up to one poll interval | Set by when you stamp | Rows already in Postgres |
| Polled table plus NOTIFY | A listening connection | Near zero | Same as polling | Seconds matter |

A job queue or broker gives you retries, scheduling and a view of waiting jobs. It's the right choice if you already run one with room to spare. But adding each row to the queue is a second write that can fail on its own. To be sure every row arrives, you need an outbox anyway. The outbox's sweep can then send the push itself. Redis-based queues also hold connections. [BullMQ's documentation](https://docs.bullmq.io/guide/connections) says each of its classes uses at least one, and workers open more for blocking commands.

Polling costs a wait of up to one poll interval, plus one query per worker on every tick. With an index on the claim column, an empty tick is one UPDATE that matches no rows.

LISTEN and NOTIFY can wake the sweep the moment a row commits. But PostgreSQL delivers a [NOTIFY](https://www.postgresql.org/docs/current/sql-notify.html) only to sessions already listening, so keep polling as a safety net for restarts.

# How to Turn the Table Into a Push Queue

The code is adapted and simplified from my two production senders, in TypeScript on Node.js for Expo's push service.

## Add a Claim Column and Mark Old Rows as Handled

Add the column and an index on it. In the same migration, stamp every row that already exists. Otherwise, the first deploy treats your whole history as new.

```sql
-- add-pushed-at.sql
ALTER TABLE notifications ADD COLUMN pushed_at timestamp(3);

-- Everything written before push existed counts as handled.
UPDATE notifications SET pushed_at = created_at WHERE pushed_at IS NULL;

CREATE INDEX notifications_pushed_at_idx ON notifications (pushed_at);
```

## Claim a Batch in One Statement

The claim is one statement. It picks the oldest unclaimed rows and locks them, skipping any that another worker holds. Then it stamps them and returns them.

```sql
-- claim-notifications.sql
UPDATE notifications
SET pushed_at = now() AT TIME ZONE 'UTC' -- the database's clock, as UTC
WHERE id IN (
  SELECT id FROM notifications
  WHERE pushed_at IS NULL
  ORDER BY id
  LIMIT $1
  FOR UPDATE SKIP LOCKED
)
RETURNING id, user_id, title, body, data, created_at;
```

Run it on its own, outside any longer transaction, so the stamp commits before the first send.

## Send in Chunks and Read Every Ticket

Before sending, drop rows too old to matter. They're already stamped, so leaving them out is enough. A notification that waited out a two-hour outage is noise when it arrives, and the in-app list still has it.

Then build one message for each row and each of its user's devices. A device is known by its push token, the address pushes are sent to. As of December 2026, [Expo's push service](https://docs.expo.dev/push-notifications/sending-notifications/) takes up to 100 messages per request. It answers with one ticket per message, in the same order.

A ticket is either ok, with an id for fetching a receipt later, or an error. The error `DeviceNotRegistered` means the phone can no longer receive pushes. Expo asks you to stop sending to that token, so delete it. An ok ticket means Expo received the message, not that the phone did.

## Hand Back Only the Rows That Got No Answer

A request can also fail as a whole. Expo's documentation treats network errors, 429s (too many requests) and 5xx responses (server errors) as temporary. You retry those with exponential backoff, waiting longer after each failure. A malformed payload won't fix itself.

When a request is rejected for its content, log it and leave its rows stamped. When the failure is temporary, stop sending. Then hand back only the rows that got no ticket, by setting `pushed_at` back to NULL. One row can mean messages to several phones. If the first phone already got its message, the row must stay stamped, or that phone gets a second copy.

In the excerpt, `outgoing` holds one message per row and device. The helper `isRetryable` is true for a network error, a timeout, a 429 or a 5xx.

```ts
// send-batch.ts
const answered = new Set<string>(); // rows with at least one ticket back
const unsent = new Set<string>(); // rows in a request that got no answer

for (let start = 0; start < outgoing.length; start += SEND_LIMIT) {
  const chunk = outgoing.slice(start, start + SEND_LIMIT);
  try {
    const tickets = await provider.send(chunk.map((item) => item.message));
    tickets.forEach((ticket, i) => {
      const { row, message } = chunk[i];
      answered.add(row.id);
      if (ticket.status === 'ok') receipts.push({ id: ticket.id, token: message.to });
      else if (ticket.details?.error === 'DeviceNotRegistered') dead.add(message.to);
    });
  } catch (error) {
    if (!isRetryable(error)) continue; // rejected for its content: would fail again
    for (const item of outgoing.slice(start)) unsent.add(item.row.id);
    break; // unreachable: the rest of the batch would fare no better
  }
}

const release = [...unsent].filter((id) => !answered.has(id));
if (release.length > 0) {
  await db.query(
    'UPDATE notifications SET pushed_at = NULL WHERE id = ANY($1::bigint[])',
    [release],
  );
}
```

A timeout is the one unclear answer. The push service may have accepted the batch and lost only the reply. Handing those rows back risks a rare duplicate. Keeping them stamped risks losing a batch that never arrived. Decide which is worse for each kind of message.

## Pause During an Outage and Read Receipts Later

The sweep is a timer with three safeguards. A flag stops a slow tick from overlapping the next one. The timer is unref'd, so it never keeps Node.js running at shutdown. And a pause doubles, up to two minutes, while the push service is down. In the excerpt, `pushPendingNotifications` runs the claim, the send and the hand-back.

```ts
// push-sweep.ts
const INTERVAL_MS = 5_000;
const MAX_PAUSE_MS = 2 * 60_000;

let running = false;
let pauseMs = 0;
let pausedUntil = 0;

async function tick(): Promise<void> {
  if (running || Date.now() < pausedUntil) return;
  running = true;
  try {
    const { released } = await pushPendingNotifications();
    if (released > 0) {
      // Provider unreachable: pause 5 s, then 10, 20 and so on, up to 2 minutes.
      pauseMs = Math.min(pauseMs === 0 ? INTERVAL_MS : pauseMs * 2, MAX_PAUSE_MS);
      pausedUntil = Date.now() + pauseMs;
    } else {
      pauseMs = 0;
    }
  } catch (error) {
    log.error({ err: error }, 'push sweep failed');
  } finally {
    running = false;
  }
}

setInterval(() => void tick(), INTERVAL_MS).unref();
```

Receipts come later. A receipt tells you whether Expo managed to hand the message to Google or Apple. Expo recommends reading receipts 15 minutes after sending. It takes up to 1,000 ticket ids per request and clears receipts after 24 hours.

A receipt can report `DeviceNotRegistered` even after an ok ticket, because Google or Apple decide that later. So keep each ticket id until its receipt is read, and delete those tokens too. Keeping the ids in memory is fine while receipts only clean up dead tokens, since a restart only delays a cleanup. Once receipts feed counts or alerts, store the ids with the delivery.

## Send One Message to Many Users Without Repeats

Sending one message to many users is called a fan-out. A campaign like this has no row per recipient to claim. So make one: a deliveries table keyed by campaign and user.

For each page of recipients, insert their delivery rows before sending, with `ON CONFLICT DO NOTHING ... RETURNING`. Then send only to the users the insert returns. If a crashed or concurrent run already wrote a user's row, the insert skips that user.

The campaign row also keeps a cursor and a lease. The cursor is the last user id already handled. The lease is a time before which no other worker may take the campaign. A worker claims a due campaign with SKIP LOCKED and holds it for up to two minutes. It sends one page, then moves the cursor. The excerpt leaves out my campaigns' expiry time and uses `unnest` where my code builds a VALUES list.

```sql
-- fan-out.sql
-- Take the most overdue campaign nobody holds, and hold it for two minutes.
UPDATE campaigns
SET status = 'SENDING',
    lease_until = (now() AT TIME ZONE 'UTC') + interval '2 minutes'
WHERE id = (
  SELECT id FROM campaigns
  WHERE status IN ('SCHEDULED', 'SENDING')
    AND send_at <= now() AT TIME ZONE 'UTC'
    AND (lease_until IS NULL OR lease_until < now() AT TIME ZONE 'UTC')
  ORDER BY send_at
  LIMIT 1
  FOR UPDATE SKIP LOCKED
)
RETURNING id, title, body, audience, cursor;

-- Per page of recipients: a row each, then send only to the user ids returned.
INSERT INTO campaign_deliveries (campaign_id, user_id, sent_at)
SELECT $1, user_id, now() AT TIME ZONE 'UTC'
FROM unnest($2::text[]) AS page(user_id)
ON CONFLICT (campaign_id, user_id) DO NOTHING
RETURNING user_id;
```

The delivery rows are what stop a rerun from sending to anyone twice. If the push service can't be reached partway through a page, delete the delivery rows of users whose phones got no ticket. Keep the cursor, and set the lease a minute ahead, so the page is read again after a pause. The same rows also count each user's campaigns for a frequency cap.

# A Worked Example: Adding Push to an Exam-Prep App

Examlo, the exam-prep app from the opening, had shown notifications only inside the app. I chose the table over BullMQ, a Redis-based job queue, because of connections. My production Redis plan allows 30 client connections, and 24 were already budgeted. The table lists the settings.

| Setting | Single notifications | Campaigns |
|---|---|---|
| Sweep runs every | 5 seconds | 15 seconds |
| Taken per tick | 100 rows | 500 recipients |
| Kept apart by | SKIP LOCKED on rows | 2-minute lease, delivery rows |
| Push service down | Pause 5 s, doubling to 2 min | Pause 1 minute, same page |
| Receipts kept | In memory | On the delivery rows |

Rows older than an hour are stamped and not sent. Campaigns reach at most about 2,000 recipients a minute, well under Expo's documented limit of 600 notifications per second per project. Only the scheduler process runs the sweep in production. In development the API runs it too, and SKIP LOCKED keeps the two apart.

My push client treats no reply within 10 seconds as unreachable, so a batch that times out is handed back. That leaves a narrow path to a duplicate. The code's comment promises only that a push is never knowingly doubled.

On the development database, with Expo replaced by a stub, the sweep claimed two rows and sent one. The other was two hours old, so it was stamped and not sent. On a real phone, a test notification was claimed within three seconds and appeared in the notification bar. A campaign to one student was sent and marked finished. A second one right after was skipped by the one-a-day cap.

Push for single notifications is live on the server. The campaign sender went out in a server release on December 2, 2026. The app version that registers phones for push, 1.3.0, isn't in the stores yet.

# Mistakes That Send a Push Twice or Lose It

It's tempting to send first and stamp afterward, so nothing is lost. Holding a row lock in an open transaction during the send has the same flaw. Both repeat a push whenever a crash, a restart or a deploy stops the sweep between the send and the commit.

Without the backfill, the first deploy goes wrong even with an age cutoff. The sweep works through the whole history in id order, one batch per tick, while new notifications wait behind it. Without a cutoff, it pushes that history to every phone registered by then.

In raw SQL, stamp with the database's clock, not your app's. My columns have no time zone. My first version passed a JavaScript Date into the claim. Postgres converted it to the session's time zone on the way in. On a development database set to Asia/Kolkata, every stamp landed five and a half hours ahead.

Make a lease outlast your slowest page, timeouts included. If it's too short, a second worker redoes a page, though the delivery rows still stop a repeat push. If it's too long, a crashed worker's campaign sits idle until the lease runs out.

The approach has limits. Every claim rewrites rows, so a very busy table leans on autovacuum, Postgres's cleanup of old row versions. And at-most-once on your side doesn't bind the push service. Expo's documentation says its system aims to hand each notification to Google or Apple at least once. So a repeat at that step, though uncommon, is more likely than a loss.

# Good Practices

- **Choose the guarantee before you write the sweep.** Stamp first when a repeat costs more than a loss, as it does for most pushes.
- **Claim with one statement that commits on its own.** An UPDATE over a FOR UPDATE SKIP LOCKED subquery lets workers share the table.
- **Hand back only rows that got no answer.** Decide on purpose whether a timeout counts as one.
- **Write each recipient's delivery row before the fan-out send.** A rerun then skips everyone it already sent to.
- **Backfill the claim column in the same migration.** Otherwise, the first deploy treats your history as new.
- **Pause while the push service is down, and delete dead tokens.** Double the pause up to a limit, and delete tokens reported as unregistered.

Your notifications can reach phones straight from the table that holds them, with no message queue. Claim and stamp each row before you send it, and a crash or a second worker will never make anyone's phone buzz twice. I'm building Examlo, a smarter way to learn, prepare, and crack an examination: https://examlo.app.
