---
title: "Cut LLM Token Costs Without Losing Accuracy"
slug: "cut-llm-token-costs-without-losing-accuracy"
description: "Learn how to scope each LLM call's context to its job, price the options with free token counts, and prove accuracy held before you ship."
featured: false
source: "local"
date: "2026-11-27"
updated: "2026-11-27"
---

If your product makes several model calls for one request, each call probably carries the same large document. A writer reads it, a checker reads it again, and when the checker rejects something, a repair and a second check read it twice more. The bill grows with every call, and most of it pays for input a model has already seen.

One of my runs showed how far that goes. Ten practice questions, written from a 40-page textbook chapter, cost $0.59 across four model calls, and about 80% of that paid for reading the chapter again and again. The questions came from five of its pages.

A cheaper model is a quality change you'd have to test from scratch, and prompt caching only pays when the cached part is read again often enough. This post covers a third option. By the end you'll be able to decide what context each call's job needs, price every option before you spend anything, run the caching math for your traffic, and measure that accuracy held.

# Why Input Tokens Dominate a Multi-Call Pipeline

A call's price is the tokens you send times the input rate, plus the tokens the model writes times the output rate. Thinking tokens, the reasoning a model does before it answers, are billed at the output rate. When a call reads a document and answers a few questions about it, input dominates: the answer check in my example read 108,353 tokens and wrote 3,382, thinking included.

A pipeline multiplies that input. A generate-then-verify design sends the source with the generator, again with the verifier, and again with every repair and re-check, because each call is a fresh request. The diagram shows the four calls of the $0.59 run, the input tokens each one read, and what passed between them.

```mermaid
flowchart TD
  A["Writer reads 47.5k"] -->|"10 questions"| B["Checker reads 108.4k"]
  B -->|"1 answer key disputed"| C["Rewriter reads 39.9k"]
  C -->|"1 new question"| D["Re-checker reads 106.9k"]
```

The re-check is the expensive surprise. It looked at one question and still read the whole chapter, so it cost almost as much as checking all ten.

## Documents Cost Different Amounts on Different Models

How a document turns into tokens depends on the vendor, and for PDFs the gap is large. Anthropic's [PDF support](https://platform.claude.com/docs/en/build-with-claude/pdf-support) converts each page to an image and sends the page's extracted text with it, so a page costs its text plus up to 1,568 tokens for the picture. Google's Gemini 3 models count a PDF page as 560 tokens at the default [media resolution](https://aistudio.google.com/docs/media-resolution). On my chapter, Claude's count came to about 2,100 tokens a page, nearly four times Gemini's. When you move one step of a pipeline to another vendor, recount its context.

Price isn't the only reason to send less. In [Lost in the Middle](https://arxiv.org/abs/2307.03172), Liu and colleagues found that models use information in the middle of a long input worse than at its start or end, so more context isn't automatically the safer choice.

## Scope Context per Call, Not per Pipeline

The idea this post teaches is to decide the context call by call, because each call's job decides what it must see. A writer that turns a topic into questions needs the topic and whatever it leans on, and a textbook topic can open by referring back to an activity two pages earlier. A checker that verifies answer keys needs the facts the questions test. One bundle for every call is simple, but it charges every call for the needs of the hungriest one.

A document also has more than one representation, and they cost different amounts. A PDF can reach a model as page images, as extracted text, or both. Text is cheap and complete: every word, wherever it is. Images are expensive and matter only where a question depends on a picture, a map or a table's layout. So keep the cheap representation whole, and send the expensive one only for the pages that matter.

# Four Ways to Shrink What a Call Reads

The table compares the common options and when each one fits.

| Approach | Saves | Risks | Fits when |
|---|---|---|---|
| Cheaper model | Price per token | Quality: a new model to test | You benchmark models anyway |
| Prompt caching | Repeat reads | A premium on each first read | Re-reads are frequent |
| Retrieval or passage | Almost all input | Facts outside the passage | Answers sit in one passage |
| Per-call scoping | Costly representations | A wrong cut, if guessed | Each call's job is local |

## When Prompt Caching Pays

A provider charges extra to write a prompt prefix to its cache and much less to read it back within the cache's lifetime. As of November 2026, Anthropic charges 1.25 times the base input price for a five-minute cache write, and 0.1 times for a read on most models, or 0.05 times on Claude Sonnet 5.5 and Opus 5.5 ([pricing](https://platform.claude.com/docs/en/about-claude/pricing)).

Call the write multiplier w and the read multiplier r. Caching adds w - 1 times the prefix's normal cost to every first call and saves 1 - r times that cost on every re-read, so it pays only when the expected number of re-reads per first call is above (w - 1) / (1 - r). The prefix size and the price cancel out, which makes this a quick check for any pipeline.

```ts
// cache-break-even.ts
// Expected re-reads of a cached prefix, per first call, before caching pays.
// Both multipliers are relative to the base input price.
export function breakEvenRereads(writeMultiplier: number, readMultiplier: number) {
  return (writeMultiplier - 1) / (1 - readMultiplier);
}

breakEvenRereads(1.25, 0.05); // 0.26: five-minute cache, reads at 0.05x
breakEvenRereads(1.25, 0.1); // 0.28: five-minute cache, reads at 0.1x
breakEvenRereads(2, 0.1); // 1.11: a one-hour cache needs more than one re-read
```

Anthropic's docs note that a five-minute cache saves money after a single read, which is true for a request that does get read again. When only some runs re-read the prefix, the average is what counts. Caching my chapter would have added $0.053 to every first check and saved about $0.20 on every re-check, so at least 26% of sets would have needed a re-check to break even. The benchmark suggested about one disputed question in 80, so roughly 11 to 13% of ten-question sets need one. That's an estimate, not a count, but it's about half the break-even. Caching would have made this set cheaper, $0.445 instead of $0.595, and the average set dearer.

# How to Scope Context per Call

## Count Before You Spend

Rebuild a few real requests exactly as production sends them, and count their parts. Token counting is free on Anthropic's API ([docs](https://platform.claude.com/docs/en/build-with-claude/token-counting)), and Vertex AI states there is no charge for its [CountTokens API](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/multimodal/get-token-count), so you can price every option without generating anything. Anthropic calls its count an estimate; for my two Claude calls it matched the billed input to the token. This function counts one option, a PDF plus text, for any Claude model.

```ts
// count-tokens.ts
import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic(); // reads ANTHROPIC_API_KEY

// What one context option would cost in input tokens. Counting is free.
export async function countInput(pdf: Buffer, text: string, model: string) {
  const { input_tokens } = await client.messages.countTokens({
    model,
    messages: [{
      role: 'user',
      content: [
        {
          type: 'document',
          source: {
            type: 'base64',
            media_type: 'application/pdf',
            data: pdf.toString('base64'),
          },
        },
        { type: 'text', text },
      ],
    }],
  });
  return input_tokens;
}
```

Counting each candidate this way gave the table below for the checker's call in my example. Only the chosen option was later measured for quality; the risks of the others are reasoned, not tested.

| What the checker reads | Input tokens | What it gives up |
|---|---|---|
| Whole PDF and whole text (as sent) | 108.4k | Nothing |
| Whole PDF only | 87.5k | The clean extracted text |
| Whole text only | 24.4k | Every picture |
| Topic pages ±1 as PDF, whole text (chosen) | 39.7k | Pictures of the other 33 pages |
| Topic pages and their text only | 17.8k | The rest of the chapter's words |
| The topic's passage only | 6.1k | Everything around the passage |

Text alone is the cheapest option that keeps every word, but a question about a map needs the map. The chosen option costs about 15,000 tokens more and keeps the pictures for the pages the questions came from.

## Keep the Cheap Representation Whole

For a checker, keep every word, so it can settle a fact the book states anywhere, and cut the page images down to the pages the work came from. Add a margin: a figure is often printed beside the words that refer to it, and a section can begin on the page before its first full paragraph. I used one page on each side.

## Map the Passage to Pages Exactly, or Don't Cut

If you extract text page by page and join the pages, you can trace a passage back to its pages exactly by counting the letters and digits before it, since joining pages and tidying whitespace change neither. If the page texts don't add up to the document text, the text came from somewhere else, and the function returns null so the caller sends the whole document. A wrong page is worse than no cut. The function is simplified from production.

```ts
// pages-of.ts
// Letters and digits only: joining pages and tidying whitespace change neither.
const significant = (text: string): number =>
  (text.normalize('NFKD').match(/[\p{L}\p{N}]/gu) ?? []).length;

// The pages (0-based) that a passage of documentText is printed on,
// or null when the page texts don't add up to the document text exactly.
export function pagesOf(
  documentText: string,
  passage: { start: number; end: number },
  pageTexts: string[],
): { first: number; last: number } | null {
  const lengths = pageTexts.map(significant);
  const total = lengths.reduce((sum, n) => sum + n, 0);
  if (total !== significant(documentText)) return null;

  const from = significant(documentText.slice(0, passage.start));
  const to = significant(documentText.slice(0, passage.end));
  if (to <= from) return null;

  let first: number | null = null;
  let pageStart = 0;
  for (const [page, length] of lengths.entries()) {
    const pageEnd = pageStart + length;
    if (first === null && from < pageEnd) first = page;
    if (first !== null && to <= pageEnd) return { first, last: page };
    pageStart = pageEnd;
  }
  return null;
}
```

## Tell the Model What It's Looking At

A cut document looks complete unless you say otherwise, and a model that believes it has the whole chapter may decide a fact is missing from the book. One line before the text prevents that. The builder below, also simplified from production, places the passage, falls back to the whole document when it can't, adds the margin and labels the cut. Only the checker gets this context; the writer and any rewrite keep the whole document.

```ts
// checker-context.ts
interface SourceDocument { pdf: Buffer; text: string; pageTexts: string[] }
interface Context { pdf: Buffer; text: string }
declare function cutPages(pdf: Buffer, from: number, to: number): Promise<Buffer>;

const PAGE_MARGIN = 1; // figures often sit on the page next to their text

export async function checkerContext(
  doc: SourceDocument,
  passage: { start: number; end: number },
): Promise<Context> {
  const printed = pagesOf(doc.text, passage, doc.pageTexts);
  if (!printed) return { pdf: doc.pdf, text: doc.text }; // can't place it: send all

  const count = doc.pageTexts.length;
  const from = Math.max(0, printed.first - PAGE_MARGIN) + 1; // 1-based for the cutter
  const to = Math.min(count - 1, printed.last + PAGE_MARGIN) + 1;
  if (from === 1 && to === count) return { pdf: doc.pdf, text: doc.text };

  const note = `(pages ${from} to ${to} of its ${count} are attached; ` +
    'the text of all of it follows)';
  return { pdf: await cutPages(doc.pdf, from, to), text: `${note}\n${doc.text}` };
}
```

## Measure With a Paired Benchmark

The cheapest strong test of a cut is a paired comparison: the same items, the same model and settings, and only the context changed. Compare answers item by item, because flips in both directions can hide inside an unchanged average, and score the task's own failure modes. For an answer checker, that means how often it catches a deliberately wrong key and how often it flags a correct one. Report items where nothing was cut separately, so they don't dilute the result.

# Worked Example: A $0.59 Set of Practice Questions

I build Examlo, an exam-prep app that writes practice questions with language models. This set covered one topic from a 40-page NCERT Class 8 social science chapter. The app wrote ten questions with Gemini 3.8 Flash, then checked every answer key with Claude Sonnet 5.5 at its xhigh effort setting. The check had moved to Sonnet two hours earlier, and this was the first set to use it; the previous book set, written and checked by Gemini, had cost $0.19.

| Call | Model | Input tokens | Cost | Share |
|---|---|---|---|---|
| Write 10 questions | Gemini 3.8 Flash | 47,515 | $0.068 | 11% |
| Check all 10 answers | Claude Sonnet 5.5 | 108,353 | $0.251 | 42% |
| Rewrite 1 question | Gemini 3.8 Flash | 39,946 | $0.059 | 10% |
| Re-check that question | Claude Sonnet 5.5 | 106,877 | $0.217 | 37% |
| Total | | 302,691 | $0.595 | 100% |

The first check carried 104,900 tokens of chapter, as the PDF and as the app's own extracted text, and only 3,400 tokens of questions and instructions. The re-check carried the same chapter for a single question. The topic was printed on pages 5 to 9.

I left the models alone, since changing them needs its own benchmark, and skipped caching for the reason above. The thinking effort stayed too, because all of Sonnet's output and thinking came to $0.037 of the set. The checker now gets pages 4 to 10 as a PDF plus the text of the whole chapter, while the writer and the rewrite still get every page. On the same production request, the check fell from 108,353 to 39,714 input tokens and the re-check from 106,877 to 38,220, which would have made the set $0.320 instead of $0.595.

Then I measured the quality. The benchmark holds 508 questions from production in 52 blocks, each block one generation's questions as the checker first saw them, from 23 illustrated chapters, with every key settled by hand against the book. I asked Sonnet again with the new context. The cut applied to 23 blocks, 226 questions; the other 29 had no located passage (21) or a passage the extracted text didn't contain (8), so they asked exactly what they had before. The table compares the two runs on the 226 questions that changed.

| On the 226 cut questions | Whole chapter | Topic pages ±1 |
|---|---|---|
| Same answer as before | Baseline | 225 of 226 |
| Solved correctly | 99.1% | 100% |
| Planted wrong keys caught | 99.6% | 99.6% |
| Correct keys flagged | 2 | 1 |
| No answer | 0 | 0 |
| Cost of these calls | $5.61 | $2.64 |
| Median call | 23 s | 17 s |

Both outcomes that changed moved to the right answer. Across the whole benchmark, including the blocks that weren't cut, Sonnet's cost for book questions fell from $20.34 to $14.50 per 1,000 questions. The measurement itself cost about $2.60 to $2.90 in Sonnet calls, and the change went live on 25 November 2026.

# Pitfalls and Limits

It's tempting to apply the checker's cut to every call once it works. The writer's topic leaned on earlier pages, and a rewrite reads what the writer read, so both kept the whole chapter. Scope each call on its own job.

Guessing page boundaries from character offsets or page counts works most of the time and fails silently the rest. Trace exactly or don't cut, and accept the cost in coverage: in my benchmark the cut applied to 23 of 52 blocks, because the rest had no passage that could be placed.

If you hash requests, replay them in a benchmark or hope for a cache hit, the cut has to produce the same bytes every time. pdf-lib, for example, stamps the current time into a new document's modification date unless you create it with updateMetadata set to false ([source](https://github.com/Hopding/pdf-lib/blob/master/src/api/PDFDocument.ts)), and two cuts of the same pages made a second apart came out different until I turned that off.

A benchmark of 226 questions on one model shows that the cut didn't make the checker worse on that set, not that it made it better: one changed answer is within noise, and the cheaper options were never measured. The saving also depends on the vendor: at 560 tokens a page, narrowing Gemini's writing and rewrite calls the same way would have saved about 1.4 cents a call, which wasn't worth any risk to the writer.

# Good Practices

- **Price the request, not the model.** Count the tokens of real requests, part by part, before you compare models or features. The context usually decides the bill.
- **Give each call the context its job needs.** Generators need the surroundings and verifiers need the facts their checks test. One shared bundle charges every call for the hungriest one.
- **Keep the cheap representation whole and fail closed.** Keep all of the text, cut the expensive representation to the parts that matter, and send everything when you can't place the relevant part exactly.
- **Run the caching math with your real re-read rate.** Caching pays when expected re-reads per first call exceed (w - 1) / (1 - r), so measure how often re-reads actually happen before you switch it on.
- **Measure the cut with a paired benchmark.** Keep the items, the model and the settings fixed, change only the context, compare answers one by one, and score the task's own failure modes.

The pipeline from the opening paid to read the same chapter four times for one set of questions. Giving the checker only the pages its job needed cut that call's cost by about half on a benchmark, with the same answer on 225 of 226 questions. I'm building Examlo, a smarter way to learn, prepare, and crack an examination: https://examlo.app.
