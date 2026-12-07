---
title: "Five PDFs Froze My Production Server for 43 Minutes"
slug: "why-servers-freeze-when-memory-runs-out"
description: "Learn why a Linux server freezes instead of crashing when memory runs out, how to find the leak, and how to make each service recover on its own."
date: "2026-12-05"
featured: false
source: "local"
---

If your API and a background worker run on the same server, they share its memory. When the worker takes too much, you might expect it to crash and restart. On a Linux server with swap, that is rarely what happens.

My server froze instead. Five PDFs read at the same time filled its 4 GB of memory. For 43 minutes the API, sign-in and even SSH stopped answering, and the kernel never killed a single process.

By the end of this article you'll be able to:

- recognize a memory freeze from the outside, even when you can't log in;
- find memory that a heap snapshot doesn't show;
- make a runaway service crash and restart on its own while everything else keeps running.

# What a Linux Server Does When Memory Runs Out

Every symptom of a freeze follows from what the kernel does when RAM is full.

Linux doesn't stop a program the moment memory runs out. First it makes room. It moves memory pages that haven't been used lately to swap, which is space on disk. It also drops pages it can read again later, such as cached files and the code of running programs.

That works while the pressure is short. When it lasts, programs keep needing the pages that were just moved out. Each one waits while its page is read back from disk, and meanwhile something else gets pushed out. This loop is called thrashing. The disk is busy all the time, and every process slows to a crawl, SSH and your health checks included.

```mermaid
flowchart TD
  A[RAM is full] --> B[Kernel moves pages to swap]
  B --> C[Kernel drops cached code]
  C --> D[Programs read pages back]
  D --> E[Every process waits on disk]
  E --> B
```

The kernel's last resort is the OOM (out-of-memory) killer, which picks a process and stops it. The [earlyoom](https://github.com/rfjakob/earlyoom) project notes that Linux invokes it "only when it has absolutely no other choice". While swap has room and cache can be dropped, it waits. So on a server with swap, running out of memory usually ends in a long freeze.

# How to Tell It Was Memory When You Can't Log In

A frozen server can look like a network outage. These signals point to memory, and you can read most of them without logging in.

| Signal | What I saw | Where to look |
|---|---|---|
| SSH stalls | "Connection timed out during banner exchange" | your SSH client |
| Health checks hang | no answer within 30 seconds | uptime check or curl |
| RAM at its ceiling | 2.8 GB rising to the full 4 GB | the VM's cloud metrics |
| Disk reads jump | from almost none to about 2,000 a second | the same metrics |
| Kernel reclaiming | `swap_reclaim_work hogged CPU` | the serial console |

The serial console helps most, because it shows the kernel's messages. Most cloud providers let you read it without SSH, such as `gcloud compute instances get-serial-port-output` on Google Cloud. A reboot is the quick way out. Afterwards, `sar -r`, `sar -S` and `sar -B` from the sysstat package show memory, swap and paging for the window you missed. `journalctl -b -1 -k` shows the previous boot's kernel log, which is where I confirmed the OOM killer had never run.

# Find the Memory a Heap Snapshot Won't Show

A heap snapshot is the usual first step in Node.js, and it misses a whole class of memory.

`process.memoryUsage()` splits a process's memory into parts ([Node.js docs](https://nodejs.org/api/process.html#processmemoryusage)). `heapUsed` is your JavaScript objects. `arrayBuffers` is the memory behind ArrayBuffers and Node Buffers. `external` covers C++ objects that JavaScript objects point to. Libraries that decode files, such as images, PDFs and archives, keep their big data in those last two.

To test for a leak, run the suspect task, force a garbage collection, and see what's still held. Memory that survives a forced collection is still referenced by something. This helper is adapted from the script I used.

```ts
// measure-memory.ts
// Run node with --expose-gc so global gc() exists.
const gc = (globalThis as { gc?: () => void }).gc;
const mb = (bytes: number) => Math.round(bytes / 1048576);

export async function heldAfter(task: () => Promise<unknown>) {
  gc?.();
  const before = process.memoryUsage();
  await task();
  gc?.();
  await new Promise((resolve) => setTimeout(resolve, 200));
  gc?.();
  const after = process.memoryUsage();
  return {
    heapMb: mb(after.heapUsed - before.heapUsed),
    buffersMb: mb(after.arrayBuffers - before.arrayBuffers),
    externalMb: mb(after.external - before.external),
  };
}
```

If `buffersMb` grows each time you run the same task, something keeps every file you read. On a Mac, don't judge by RSS: macOS compresses memory, so RSS can stay well below what the process holds.

My leak was in [pdf.js](https://mozilla.github.io/pdf.js/). It splits its work into a main side and a worker side. In Node, it usually runs the worker side inside your own process, which the library calls a fake worker. Each open document keeps its data and the pictures it decoded until you clean it up or destroy it, and my code did neither.

# Four Fixes, From Root Cause to Safety Net

The first fix removes the cause. Each one after it limits the damage when something else goes wrong.

## 1. Free What You Open

Wrap the library's open and close in one helper, with the close in a `finally` block, so every code path reaches it. In pdf.js 6 the document object has no `destroy()` method. You destroy it through its [loading task](https://mozilla.github.io/pdf.js/api/draft/module-pdfjsLib-PDFDocumentLoadingTask.html), and my first try failed with `pdf.destroy is not a function`.

When you read many pages, also free each page's decoded pictures as you go. The document's [`cleanup()`](https://mozilla.github.io/pdf.js/api/draft/module-pdfjsLib-PDFDocumentProxy.html) frees what it has decoded on both sides, and it must never run during a render. This version is simplified from production.

```ts
// read-pdf.ts
import {
  getDocument,
  OPS,
  type PDFDocumentProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import pLimit from 'p-limit';

const slot = pLimit(2); // at most two PDFs open in this process

export function withPdf<T>(
  bytes: Uint8Array,
  read: (pdf: PDFDocumentProxy) => Promise<T>,
) {
  return slot(async () => {
    const pdf = await getDocument({ data: bytes }).promise;
    try {
      return await read(pdf);
    } finally {
      await pdf.loadingTask.destroy().catch(() => undefined);
    }
  });
}

export const pagesWithImages = (bytes: Uint8Array) =>
  withPdf(bytes, async (pdf) => {
    let count = 0;
    for (let n = 1; n <= pdf.numPages; n += 1) {
      const { fnArray } = await (await pdf.getPage(n)).getOperatorList();
      if (fnArray.includes(OPS.paintImageXObject)) count += 1;
      await pdf.cleanup(); // drop this page's decoded pictures now
    }
    return count;
  });
```

## 2. Cap How Many Run at Once

Running CPU-bound work in parallel on Node's single JavaScript thread rarely makes it faster. My five PDFs started together just took turns: 16.8 seconds together against 16.9 seconds one after another. Each file in flight still held its own memory, so the parallel run multiplied the peak and saved no time.

So the memory-heavy step goes behind a small queue, which the [p-limit](https://github.com/sindresorhus/p-limit) package provides in the code above. I allow two at once, so one huge file can't hold up every small one behind it. Gate only the heavy step, and let the rest of the job, such as waiting on a remote API, overlap freely.

## 3. Give Every Container a Ceiling, With Swap Off

A ceiling makes sure the next cause, whatever it is, takes down one service and not the machine. When a container goes over its memory limit, the kernel kills a process inside that container only. With a restart policy, Docker starts it again while the other containers keep running.

Set the swap limit as well. By default, a container with a memory limit can use as much again in swap if the host has swap ([Docker docs](https://docs.docker.com/engine/containers/resource_constraints/)), which brings the thrashing back. Setting `memswap_limit` equal to the limit turns swap off for that container.

```yaml
# docker-compose.yml
services:
  worker:
    restart: unless-stopped
    deploy:
      resources:
        limits:
          memory: 2G
    # Equal to the limit, so this container never swaps.
    memswap_limit: 2G
```

The ceiling also changes Node's heap. On Node 22, the default heap ceiling followed the container's limit when I measured it.

| Container limit | Node's default heap ceiling |
|---|---|
| none, on a 4 GB machine | about 2,000 MB |
| 768 MB | 396 MB |
| 1 GB | 524 MB |
| 2 GB | 1,048 MB |

A tight limit can therefore turn into "JavaScript heap out of memory" in a service that ran fine before. Set each ceiling well above what the service uses, or set `--max-old-space-size` yourself.

## 4. Alert From Outside the Server

A frozen server can't report its own problem. Point an outside uptime check at an endpoint that answers only when the service can really serve, such as one that queries the database. Check from several regions, and alert when more than one fails for a few minutes, so a single flaky region doesn't page you. I had no alert and found this outage when I couldn't sign in.

# The Numbers Before and After

The server ran the API and a background worker for Examlo, an exam-prep app that reads textbook chapters with language models. I had started five chapter readings within 15 seconds. Incoming traffic stayed normal, so it wasn't an attack. After a reset brought everything back, the worker held 1.2 GB after reading just two chapters, which pointed at the leak.

I measured the fix on the PDF reading alone, with five illustrated textbook chapters of 16 to 21 pages.

| Five illustrated chapters | Before | After |
|---|---|---|
| Read together: peak buffers | 2,317 MB | 258 MB |
| Read together: held after GC | 2,053 MB | 119 MB |
| One by one: held after GC | 1,057 MB | 8 MB |
| Read together: time | 21.3 s | 18.7 s |

The per-page cleanup alone took the largest chapter's peak from 520 MB to 178 MB. The code fix and the memory ceilings were merged the same day and ship with the next release. An uptime check already runs every minute from three regions.

# Four Rules So Running Out of Memory Costs One Restart

- **Look past the heap.** Buffers and native objects from file libraries don't show in a heap snapshot. Compare `arrayBuffers` and `external` before and after a forced collection.
- **Close native resources in `finally`.** A library with a worker or native state needs an explicit destroy on every code path. Check the current API, since pdf.js 6 moved that call to the loading task.
- **Gate memory-heavy work.** On one JavaScript thread, parsing files in parallel adds memory and no speed. Revisit old concurrency settings when the inputs change.
- **Set swap together with the memory limit.** A Docker memory limit alone allows as much again in swap. Make them equal, and leave room for Node's heap, which shrinks with the limit.

Memory will run out again someday, for a reason nobody can predict yet. With these in place, it should cost one service a restart instead of costing everyone 43 minutes. I'm building Examlo, a smarter way to learn, prepare, and crack an examination: https://examlo.app.
