---
title: "Find the LLM Calls That Are Eating Your Budget"
slug: "per-call-llm-cost-attribution"
description: "Learn what to record for every LLM call and how to show it, so a run's cost points at the call to fix instead of hiding it in a total."
featured: false
source: "local"
date: "2026-11-27"
updated: "2026-11-27"
---

You know which model calls a request can make, because they're in your code. What the code can't tell you is what each of them cost on a particular run. That depends on what happened at runtime: how many tokens a document turned into, how long the model thought, and whether a retry, a backup model or a second check ran this time. Record only the request's total, and those details are added together and lost. Record them but show only the total, and they're out of sight when you need them.

I was in the second case. A run's log page showed a cost of $0.59 and named one model, the inexpensive one that wrote the content. The per-call records behind it showed that 79% of the cost went to two calls to a different and pricier model that the page never mentioned.

This post covers per-call cost attribution: what to record for each model call, how to price it so the numbers stay true, and how to show a run so the expensive call names itself. By the end you'll have a row schema, a cost function, a display design and a query you can adapt.

# Why a Total Can't Tell You Which Call to Fix

A call's cost is a sum of terms: uncached input tokens at the input rate, cache reads and cache writes at their own rates, and visible output plus thinking at the output rate. Thinking tokens are the reasoning a model does before it answers; they're billed as output and nobody reads them. Every one of those terms is decided by the call itself: which model answered, how much context it was sent, how long it thought, and whether it was a retry, a backup model taking over, or a re-check of a fix.

A run's total adds calls priced at different rates, and an addition can't be taken apart afterwards. Three hundred thousand input tokens and $0.59 fit a dozen cheap calls just as well as two expensive ones. Even the token total misleads once two models are involved, because the same token costs a different amount on each.

Cost attribution means assigning each dollar to the unit that caused it. The smallest useful unit is the call. With one row per call you can group upward to the step, the run, the feature or the customer, and without it no grouping is possible. When spend is concentrated, as it was in my run, where two of four calls made up 79%, the rows show you exactly where to work.

# Where the Numbers Can Come From

There are four common sources of cost data, and they answer different questions. The table compares them.

| Source | Tells you | Can't tell you |
|---|---|---|
| Provider reports | Spend by model, key and day | Which run or step spent it |
| Run totals in your app | What one request cost | Which call to fix |
| Traces with GenAI spans | Tokens and models per call | Cost, unless you price it |
| A per-call ledger | Cost by call, run or customer | Anything you didn't record |

Provider reports are accurate but coarse, because the provider never sees your run or your feature. Anthropic's [Usage and Cost API](https://platform.claude.com/docs/en/manage-claude/usage-cost-api), for example, groups usage by API key, workspace, model and service tier in buckets of a minute, an hour or a day, and reports cost by the day. They're the right tool for reconciling your own numbers with the invoice.

Tracing gets you per-call data if you already run it. OpenTelemetry's [GenAI semantic conventions](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/registry/attributes/gen-ai.md), still marked as in development, define attributes for input, output, cache-read, cache-write and reasoning tokens, and for both the requested and the responding model. They define no cost attribute, so whichever way you collect usage, pricing it is your job. A ledger table in your own database is the better home when cost is a product number, one that support pages, finance or a per-customer report need to read months later.

# What to Record for Each Call

Record one row per billed call, written by a single wrapper that every model call goes through. The diagram shows the path, including the part that's easiest to miss: a call that was billed and then failed still gets its row.

```mermaid
flowchart TD
  A["A wrapper on every call"] --> B["Provider bills the call"]
  B -->|"answered or failed"| C["Write one priced row"]
  C --> D["Run view, cost queries"]
```

The interface below is the row I'd start from. Each field is there to answer a question about cost, and the comments say which.

```ts
// llm-call-row.ts
// One row per billed model call.
export interface LlmCallRow {
  callId: string; // unique, so writing the same call twice is a no-op
  runId: string; // the user request or job this call served
  task: string; // what the call is for: 'write', 'check', 'rewrite'
  units: number; // items the call carried, such as 10 questions
  requestedModel: string; // differs from model when a backup answered
  model: string; // the model that answered and was billed
  attempt: number; // 1, or more for a retry
  inputTokens: number; // every prompt token, cached ones included
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number; // visible output only
  thinkingTokens: number; // billed as output, never shown
  costMicroUsd: number; // integer micro-dollars, priced when billed
  priceVersion: string; // which price table priced it
  latencyMs: number;
  stopReason: string | null; // a cut-off or a refusal is worth seeing
  finishedAt: Date;
}
```

A few of these fields carry most of the value. The task is what lets you group a thousand runs into "checking costs this much". The pair of requested and answering model shows when a fallback quietly moved a call to a different price, and OpenTelemetry's conventions keep the same pair. Thinking gets its own column because it can dwarf the visible output: in my example a repair call wrote 769 tokens and thought for 6,929. The units field is the one I didn't have, and the pitfalls section explains what that cost me.

Write the row when the provider bills the call, whether or not your code then succeeds. A response that comes back off-schema, a refusal, or a call that times out and hands over to a backup model all cost money, and a ledger that only records the happy path will never match the invoice. A unique call id lets you write the row as soon as the call is billed and again in a run's final write, with the second write doing nothing.

Normalize the token fields once, in the wrapper, because vendors report them differently. Anthropic's `input_tokens` counts only the tokens after the last cache breakpoint, so the full prompt is that plus cache reads plus cache writes ([prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)). Gemini's `promptTokenCount` already includes the cached part, which it also reports as `cachedContentTokenCount` ([API reference](https://aistudio.google.com/api-reference/generate-content)). Add or subtract in one place so every row means the same thing.

# Price Each Call When It's Billed

Compute the cost when you write the row, store it as integer micro-dollars, and store which price table produced it. Prices change and introductory rates end, so a cost recomputed at read time with today's table quietly reprices history. Floats drift when you add up thousands of rows, and integers don't. The function below is adapted from production, with Anthropic's list prices for Claude Sonnet 5.5 as of November 2026 ([pricing](https://platform.claude.com/docs/en/about-claude/pricing)).

```ts
// price-call.ts
// Rates in nano-dollars per token keep the arithmetic in integers.
interface Rates {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

export const PRICE_VERSION = '2026-11';
const RATES: Record<string, Rates> = {
  // $2 in, $0.10 cache read, $2.50 five-minute cache write, $10 out, per million
  'claude-sonnet-5-5': {
    input: 2_000,
    cacheRead: 100,
    cacheWrite: 2_500,
    output: 10_000,
  },
};

export function costMicroUsd(call: LlmCallRow): number | null {
  const rates = RATES[call.model];
  if (!rates) return null; // an unpriced model is unknown, not free
  const uncached = call.inputTokens - call.cacheReadTokens - call.cacheWriteTokens;
  const nano =
    uncached * rates.input +
    call.cacheReadTokens * rates.cacheRead +
    call.cacheWriteTokens * rates.cacheWrite +
    (call.outputTokens + call.thinkingTokens) * rates.output;
  return Math.round(nano / 1_000);
}
```

Returning null for an unknown model, rather than zero, forces the caller to decide what an unpriced call means. A dashboard that silently counts a new model as free reads cheap at exactly the moment it's wrong.

# Show a Run Call by Call

The display matters as much as the data, because the point is that a person sees what to fix without running a query. These are the rules I'd keep.

List the calls in the order they started. A row is usually written when the call finishes, so its start is its finish time minus its latency; ordering by finish would put a quick check that began after a slow rewrite in the wrong place. Name each call from the same task list the rest of your system uses, so the page can't drift from it.

Add a note only when something sets a call apart: a re-check after a rewrite, a retry, a backup model answering, an answer that was cut off or declined, or which request of a split run it served. Most calls get no note, which is what makes the unusual ones stand out.

Show each call's share of the total, and show money precisely enough that the column adds up. Rounded to cents, my four calls read $0.07, $0.25, $0.06 and $0.22, which sum to $0.60 under a total of $0.59. To a tenth of a cent they read $0.068, $0.251, $0.059 and $0.217, which sum to the $0.595 the total shows. Show the run's time as first start to last finish, not as the sum of the calls: my four calls took just under four minutes between them, and the run took 4 minutes 22 seconds.

The notes logic is short. This version is simplified from production.

```ts
// call-notes.ts
const FINISHED = new Set(['STOP', 'end_turn', 'stop_sequence']);

// Short notes for whatever sets a call apart. Most calls get none.
export function notesFor(calls: LlmCallRow[]): string[][] {
  const rewritten = new Set<string>();
  return calls.map((call) => {
    const notes: string[] = [];
    if (call.task === 'check' && rewritten.has(call.runId)) {
      notes.push('re-check after a rewrite');
    }
    if (call.task === 'rewrite') rewritten.add(call.runId);
    if (call.attempt > 1) notes.push(`attempt ${call.attempt}`);
    if (call.requestedModel !== call.model) {
      notes.push(`backup for ${call.requestedModel}`);
    }
    if (call.stopReason && !FINISHED.has(call.stopReason)) {
      notes.push(`stopped: ${call.stopReason}`);
    }
    return notes;
  });
}
```

Put the breakdown on the page that already shows the total. People look where the total is, and a breakdown kept on a separate analytics page tends to be found only after someone has already gone looking.

# Find the Expensive Kind of Call Across Runs

The run view tells you about one request. To decide what to work on next, group the ledger by task and model over a period. This query, written for PostgreSQL, ranks the kinds of call by spend and shows the averages that usually explain it.

```sql
-- cost-by-task.sql
-- Which kind of call cost the most over the last 14 days, and why.
SELECT task,
       model,
       count(*) AS calls,
       round(avg(input_tokens)) AS avg_input,
       round(avg(thinking_tokens)) AS avg_thinking,
       round(sum(cost_micro_usd) / 1e6, 2) AS usd,
       round(100.0 * sum(cost_micro_usd)
             / sum(sum(cost_micro_usd)) OVER (), 1) AS pct
FROM llm_calls
WHERE finished_at > now() - interval '14 days'
GROUP BY task, model
ORDER BY usd DESC;
```

A high average input points at context, a high average thinking count points at effort settings, and a task that appears under two models points at fallbacks. Each of those is a different fix.

# Worked Example: The $0.59 Hidden Behind One Number

I build Examlo, an exam-prep app that writes practice questions with one model and checks every answer key with another. One ten-question set cost $0.59. Its log page showed that total, 302.7k input and 20.1k output tokens, and one model name, Gemini 3.8 Flash, because the job record kept only the writing model.

The app already kept a usage ledger with one row per billed call, so the audit was a matter of reading this run's rows. The table shows what they said; the card built afterwards also has columns for output plus thinking and for time.

| Call | Model | Input tokens | Cost | Share |
|---|---|---|---|---|
| Question writing | Gemini 3.8 Flash | 47,515 | $0.068 | 11% |
| Answer check | Claude Sonnet 5.5 | 108,353 | $0.251 | 42% |
| Question repair | Gemini 3.8 Flash | 39,946 | $0.059 | 10% |
| Re-check after a rewrite | Claude Sonnet 5.5 | 106,877 | $0.217 | 37% |
| Total, 4 calls | | 302,691 | $0.595 | 100% |

The two answer checks, on a model the page never named, were 79% of the cost. Each one re-read the whole 40-page chapter the questions came from, so re-checking one rewritten question cost $0.217. That pointed straight at the fix, which was to give the checker only the pages its questions came from. On a 226-question benchmark those calls went from $5.61 to $2.64 with the same answer on 225, and that change is a story of its own.

The lasting change was to make the audit unnecessary. Every admin page that quotes a run's cost, six of them, now carries an AI calls card: one row per call with the audit's columns, the notes described above and a total row. The service that owns the ledger serves each job's rows, and the app adds what only it knows, such as which jobs make up a run and which check is a re-check. Rendered with this set's real numbers, the card reproduced the hand-made audit table exactly, and it went live on 25 November 2026.

# Pitfalls and Limits

Storing one model per run is the mistake that hid my bill. A run that calls two models needs both on record, or the cheap one takes the blame and the credit.

Folding thinking into output hides what can be most of a call's output bill: my repair call thought for nine times as many tokens as it wrote. Keep thinking in its own column, even though it's billed at the output rate.

Recording usage only when your code succeeds leaves out calls that were billed and then failed. The ledger will run below the invoice, and the gap will be exactly the calls you most need to see.

Recomputing cost at read time reprices history whenever a price changes. Price at write time and keep the price version on the row.

My ledger didn't record how many items each call carried, so the card names the first call "Question writing" where my hand-written audit said "Write 10 questions", and cost per question has to be worked out from the run instead of read off the row. Record the units when you design the table; adding them later doesn't help the rows you already have.

A per-call view also has a limit worth knowing. It tells you which call costs the most, not whether that call is worth its price, and the answer to that needs a quality measurement alongside it.

# Good Practices

- **Wrap every model call once.** A single wrapper that writes the row is the only way to be sure no call path skips it, including retries and fallbacks.
- **Record a row for every billed call.** Failures, refusals and handovers to a backup model cost money, so they belong in the ledger beside the successes.
- **Split tokens the way they're billed.** Keep uncached input, cache reads, cache writes, visible output and thinking apart, and normalize each vendor's fields in the wrapper.
- **Price at write time, in integers.** Store micro-dollars and the price table's version, so totals add up exactly and history never reprices.
- **Show the breakdown where the total is.** One line per call in start order, a share column, notes only for what's unusual and money that adds up to the total.
- **Record the unit of work.** The number of items a call carried turns cost per call into cost per item, which is usually the number the business asks for.

A total of $0.59 told me there was a problem, and only the four rows behind it told me which call to fix. If your logs show a cost per request, the rows underneath are what turn that number into a decision. I'm building Examlo, a smarter way to learn, prepare, and crack an examination: https://examlo.app.
