// Tests for the content index, the sync's ownership rules and the redirects: npm run test:content
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canSyncDelete, canSyncWrite, dayOf, filesShowingImage, imageRefs, ownerOf, readContentFile } from "./content-files.mjs";
import { buildIndex, main, serializeIndex, writeIndex } from "./content-index.mjs";
import { readRedirects, withRedirect, withoutRedirectsTo, writeRedirects } from "./content-redirects.mjs";

const fm = (fields, body = "Body text.\n") =>
  `---\n${Object.entries(fields).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n---\n\n${body}`;

// A throwaway site with the given files, removed after the test.
function site(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portfolio-content-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return root;
}

const DAY = "2026-01-05";
const synced = (slug, title, extra = {}) => fm({ title, slug, description: `About ${title}.`, featured: false, date: DAY, ...extra });
const local = (slug, title) => fm({ title, slug, description: `About ${title}.`, featured: false, source: "local", date: DAY });

test("the index lists local posts beside synced ones, articles by title", (t) => {
  const root = site(t, {
    "content/articles/zebra.md": synced("zebra", "Zebra Crossings", { notionId: "page-1" }),
    "content/articles/apple.md": local("apple", "Apple Pie"),
    "content/articles/mango.md": synced("mango", "Mango Season"),
  });
  const { index, problems } = buildIndex(root);
  assert.deepEqual(problems, []);
  assert.deepEqual(index.articles.map((a) => a.slug), ["apple", "mango", "zebra"]);
  assert.deepEqual(index.articles[0], {
    title: "Apple Pie",
    slug: "apple",
    description: "About Apple Pie.",
    featured: false,
    date: DAY,
    updated: DAY,
  });
});

test("notes keep the learning order before titles", (t) => {
  const root = site(t, {
    "content/notes/aws.md": synced("aws", "AWS"),
    "content/notes/react.md": synced("react", "React"),
    "content/notes/git.md": synced("git", "Git and GitHub"),
    "content/notes/cooking.md": synced("cooking", "Cooking"),
  });
  const { index } = buildIndex(root);
  assert.deepEqual(index.notes.map((n) => n.slug), ["git", "react", "aws", "cooking"]);
});

test("descriptions lose stray line breaks, titles keep theirs", (t) => {
  const root = site(t, {
    "content/articles/x.md": fm({ title: "\nLeading", slug: "x", description: "Ends with a break.\n", date: DAY }),
  });
  const [entry] = buildIndex(root).index.articles;
  assert.equal(entry.title, "\nLeading");
  assert.equal(entry.description, "Ends with a break.");
});

test("the check names bad front matter, a slug that isn't the file name and a missing image", (t) => {
  const root = site(t, {
    "content/articles/good.md": synced("good", "Good", {}),
    "content/articles/renamed.md": synced("other-name", "Renamed"),
    "content/articles/untitled.md": fm({ slug: "untitled", description: "No title.", date: DAY }),
    "content/articles/pictures.md": synced("pictures", "Pictures") + "\n![A chart](/content-images/articles/pictures-1.png)\n",
  });
  const { problems } = buildIndex(root);
  assert.equal(problems.length, 3);
  assert.match(problems.join("\n"), /renamed\.md: its slug "other-name" doesn't match the file name/);
  assert.match(problems.join("\n"), /untitled\.md: needs a title/);
  assert.match(problems.join("\n"), /pictures\.md: shows \/content-images\/articles\/pictures-1\.png/);
});

test("a post needs the day it was published, and updated defaults to it", (t) => {
  const root = site(t, {
    "content/articles/a.md": synced("a", "A", { updated: "2026-02-01" }),
    // Unquoted, YAML reads the day as a Date; it comes back as the same day.
    "content/articles/b.md": "---\ntitle: B\nslug: b\ndescription: About B.\ndate: 2026-01-05\n---\n\nBody.\n",
    "content/articles/undated.md": fm({ title: "Undated", slug: "undated", description: "No date." }),
    "content/articles/impossible.md": synced("impossible", "Impossible", { date: "2026-02-30" }),
    "content/articles/backwards.md": synced("backwards", "Backwards", { updated: "2025-12-31" }),
  });
  const { index, problems } = buildIndex(root);
  assert.deepEqual(
    index.articles.map(({ slug, date, updated }) => ({ slug, date, updated })),
    [
      { slug: "a", date: DAY, updated: "2026-02-01" },
      { slug: "b", date: DAY, updated: DAY },
    ],
  );
  assert.equal(problems.length, 3);
  assert.match(problems.join("\n"), /undated\.md: needs a date/);
  assert.match(problems.join("\n"), /impossible\.md: needs a date/);
  assert.match(problems.join("\n"), /backwards\.md: updated must be a day .* no earlier than its date/);
});

test("dayOf keeps real days only", () => {
  assert.equal(dayOf("2026-07-22"), "2026-07-22");
  assert.equal(dayOf(new Date("2026-07-22T00:00:00Z")), "2026-07-22");
  assert.equal(dayOf("2026-7-22"), null);
  assert.equal(dayOf("2026-07-22T10:00:00Z"), null);
  assert.equal(dayOf("2026-13-01"), null);
  assert.equal(dayOf(undefined), null);
});

test("a rename sends every old URL straight to the post's new one", (t) => {
  let redirects = withRedirect({}, "/notes/a", "/notes/b");
  redirects = withRedirect(redirects, "/notes/b", "/notes/c");
  assert.deepEqual(redirects, { "/notes/a": "/notes/c", "/notes/b": "/notes/c" });

  // Renamed back, /notes/a is a post again, so it stops redirecting.
  redirects = withRedirect(redirects, "/notes/c", "/notes/a");
  assert.deepEqual(redirects, { "/notes/b": "/notes/a", "/notes/c": "/notes/a" });
  assert.deepEqual(withoutRedirectsTo(redirects, "/notes/a"), {});

  const root = site(t, {});
  fs.mkdirSync(path.join(root, "content"));
  assert.equal(writeRedirects(root, redirects), true);
  assert.equal(writeRedirects(root, redirects), false);
  assert.deepEqual(Object.keys(readRedirects(root)), ["/notes/b", "/notes/c"]);
});

test("the check catches a redirect that hides a post or leads to none", (t) => {
  const root = site(t, {
    "content/notes/a.md": synced("a", "A"),
    "content/notes/b.md": synced("b", "B"),
    "content/redirects.json": JSON.stringify({
      "/notes/old-a": "/notes/a",
      "/notes/b": "/notes/a",
      "/notes/old-c": "/notes/c",
    }),
  });
  const { problems } = buildIndex(root);
  assert.equal(problems.length, 2);
  assert.match(problems.join("\n"), /\/notes\/b is a post again/);
  assert.match(problems.join("\n"), /\/notes\/old-c leads to \/notes\/c, which isn't a post/);
});

test("writeIndex rewrites the index only when it changed, and --check catches a stale one", (t) => {
  const root = site(t, { "content/articles/a.md": local("a", "A") });
  const { index } = buildIndex(root);
  assert.equal(writeIndex(root, index), true);
  assert.equal(writeIndex(root, index), false);
  assert.equal(fs.readFileSync(path.join(root, "content/index.json"), "utf8"), serializeIndex(index));

  const log = t.mock.method(console, "log", () => {});
  const error = t.mock.method(console, "error", () => {});
  assert.equal(main(["--check"], root), 0);
  fs.writeFileSync(path.join(root, "content/articles/b.md"), local("b", "B"));
  assert.equal(main(["--check"], root), 1);
  assert.equal(main([], root), 0);
  assert.equal(main(["--check"], root), 0);
  assert.ok(log.mock.callCount() > 0 && error.mock.callCount() === 1);
});

test("a broken post stops the index from being written", (t) => {
  const root = site(t, {
    "content/articles/a.md": local("a", "A"),
    "content/articles/b.md": fm({ title: "B", slug: "b" }),
  });
  t.mock.method(console, "error", () => {});
  assert.equal(main([], root), 1);
  assert.equal(fs.existsSync(path.join(root, "content/index.json")), false);
});

test("a local post is never the sync's to write or delete", () => {
  const post = { data: { source: "local", slug: "a" } };
  assert.equal(ownerOf(post.data).kind, "local");
  assert.equal(canSyncWrite(post, "page-1").ok, false);
  assert.match(canSyncWrite(post, "page-1").reason, /local post/);
  assert.equal(canSyncDelete(post, "page-1"), false);
});

test("a file stamped by one Notion page is not another page's", () => {
  const file = { data: { notionId: "page-1" } };
  assert.equal(canSyncWrite(file, "page-1").ok, true);
  assert.equal(canSyncWrite(file, "page-2").ok, false);
  assert.equal(canSyncDelete(file, "page-1"), true);
  assert.equal(canSyncDelete(file, "page-2"), false);
});

test("unstamped files from before ownership stamps are the sync's", () => {
  const legacy = { data: { title: "Old", slug: "old" } };
  assert.equal(ownerOf(legacy.data).kind, "legacy");
  assert.equal(canSyncWrite(legacy, "page-9").ok, true);
  assert.equal(canSyncDelete(legacy, "page-9"), true);
  assert.equal(canSyncWrite(null, "page-9").ok, true);
  assert.equal(canSyncDelete(null, "page-9"), false);
});

test("an image another post shows is found before it could be deleted", (t) => {
  const root = site(t, {
    "content/articles/a.md": local("a", "A") + "\n![x](/content-images/articles/shared-1.png)\n",
    "content/notes/b.md": synced("b", "B"),
  });
  assert.deepEqual(imageRefs(readContentFile(path.join(root, "content/articles/a.md")).content), ["/content-images/articles/shared-1.png"]);
  assert.equal(filesShowingImage(root, "/content-images/articles/shared-1.png").length, 1);
  assert.equal(filesShowingImage(root, "/content-images/articles/shared-1.png", [path.join(root, "content/articles/a.md")]).length, 0);
});
