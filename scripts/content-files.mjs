// Reading the site's Markdown content, and deciding who owns each file.
//
// Two writers put Markdown into content/articles and content/notes:
// - the Notion sync (scripts/notion-sync.js), which stamps `notionId` into the
//   front matter of every file it writes;
// - people and tools adding a post by hand, who mark it `source: "local"`.
// Files from before this rule carry neither field; the sync wrote them.
// The sync only overwrites or deletes a file it can show it owns, so a local
// post is never touched.

import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";

export const CONTENT_TYPES = ["notes", "articles"];

/** Every Markdown file of one content type, sorted by file name. */
export function listContentFiles(root, type) {
  const dir = path.join(root, "content", type);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => path.join(dir, name));
}

/** A content file's front matter and body, or null when there is no such file. */
export function readContentFile(file) {
  if (!fs.existsSync(file)) return null;
  const parsed = matter(fs.readFileSync(file, "utf8"));
  return { data: parsed.data || {}, content: parsed.content };
}

/**
 * A front matter day ("2026-07-22") as that string, or null when it isn't one.
 * YAML reads an unquoted day as a Date at midnight UTC, which is turned back into the same day.
 */
export function dayOf(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  // A day that doesn't exist, such as 2026-02-30, doesn't come back the same.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

/** Who wrote a file, read from its front matter. */
export function ownerOf(data) {
  if (data && data.source === "local") return { kind: "local" };
  if (data && typeof data.notionId === "string" && data.notionId) {
    return { kind: "notion", notionId: data.notionId };
  }
  return { kind: "legacy" };
}

/**
 * Whether the Notion page `pageId` may write over `existing` (a readContentFile
 * result, or null when the file doesn't exist). A local post is never the
 * sync's, a file stamped by another page is that page's, and an unstamped file
 * from before ownership stamps is the sync's own.
 */
export function canSyncWrite(existing, pageId) {
  if (!existing) return { ok: true };
  const owner = ownerOf(existing.data);
  if (owner.kind === "local") {
    return { ok: false, reason: 'a local post (source: "local") already uses this slug' };
  }
  if (owner.kind === "notion" && owner.notionId !== pageId) {
    return { ok: false, reason: `Notion page ${owner.notionId} already uses this slug` };
  }
  return { ok: true };
}

/**
 * Whether the sync may delete `existing` on behalf of the Notion page `pageId`,
 * which was removed from Notion or renamed. The sync's cache names the page;
 * the file's own stamp has the last word.
 */
export function canSyncDelete(existing, pageId) {
  if (!existing) return false;
  const owner = ownerOf(existing.data);
  if (owner.kind === "local") return false;
  if (owner.kind === "notion") return owner.notionId === pageId;
  return true;
}

const IMAGE_REF = /!\[[^\]]*\]\((\/content-images\/[^)\s]+)/g;

/** The site-relative image paths a Markdown body shows, such as "/content-images/articles/x-1.png". */
export function imageRefs(markdown) {
  return [...String(markdown || "").matchAll(IMAGE_REF)].map((m) => m[1]);
}

/** The content files, other than `except`, whose Markdown shows the image `imagePath`. */
export function filesShowingImage(root, imagePath, except = []) {
  const skip = new Set(except.map((file) => path.resolve(file)));
  const users = [];
  for (const type of CONTENT_TYPES) {
    for (const file of listContentFiles(root, type)) {
      if (skip.has(path.resolve(file))) continue;
      if (fs.readFileSync(file, "utf8").includes(imagePath)) users.push(file);
    }
  }
  return users;
}
