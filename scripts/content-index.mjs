// Builds content/index.json from the Markdown files themselves.
//
// The index lists every file in content/articles and content/notes, whoever
// wrote it, so a post added by hand stays listed when the Notion sync runs.
// It also checks the content: front matter, slugs, dates, images and the
// redirects in content/redirects.json.
//
//   node scripts/content-index.mjs           check the content, then write the index
//   node scripts/content-index.mjs --check   check, and fail if the index is out of date
//
// `predev`, `prebuild` and the sync all run it, so the index always matches the files.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CONTENT_TYPES, dayOf, imageRefs, listContentFiles, readContentFile } from "./content-files.mjs";
import { REDIRECTS_FILE, readRedirects, redirectProblems } from "./content-redirects.mjs";

// The slugs the Notion sync makes: lowercase words of letters, digits and underscores, joined by hyphens.
const SLUG = /^[a-z0-9_]+(?:-[a-z0-9_]+)*$/;

// Notes are listed in learning order first, then by title (moved here from notion-sync.js unchanged).
const CUSTOM_ORDER_KEYS = [
  "git",
  "javascript",
  "typescript",
  "node",
  "express",
  "jwt",
  "react",
  "recoil",
  "next",
  "mongodb",
  "sql",
  "postgresql",
  "prisma",
  "aws",
];

export function getCustomOrderIndex(note) {
  const title = (note.title || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const slug = (note.slug || "").toLowerCase().replace(/[^a-z0-9]/g, "");

  const checkTarget = (target) => {
    if (target.includes("github") || target.includes("git")) return "git";
    if (target.includes("javascript")) return "javascript";
    if (target.includes("typescript")) return "typescript";
    if (target.includes("nodejs") || target.includes("node")) return "node";
    if (target.includes("express")) return "express";
    if (target.includes("jwt") || target.includes("jsonwebtoken") || target.includes("token")) return "jwt";
    if (target.includes("react")) return "react";
    if (target.includes("recoil")) return "recoil";
    if (target.includes("nextjs") || target.includes("next")) return "next";
    if (target.includes("mongodb") || target.includes("mongo")) return "mongodb";
    if (target.includes("postgresql") || target.includes("postgres")) return "postgresql";
    if (target.includes("sql")) return "sql"; // after postgresql, which also contains "sql"
    if (target.includes("prisma")) return "prisma";
    if (target.includes("aws")) return "aws";
    return null;
  };

  const key = checkTarget(title) || checkTarget(slug);
  if (!key) return Infinity;
  const index = CUSTOM_ORDER_KEYS.indexOf(key);
  return index === -1 ? Infinity : index;
}

/** Articles by title; notes in learning order, then by title. */
export function sortEntries(type, entries) {
  const byTitle = (a, b) => a.title.localeCompare(b.title);
  if (type !== "notes") return [...entries].sort(byTitle);
  return [...entries].sort((a, b) => {
    const idxA = getCustomOrderIndex(a);
    const idxB = getCustomOrderIndex(b);
    if (idxA !== idxB) return idxA - idxB;
    return byTitle(a, b);
  });
}

/** The index for the content under `root`, and every problem found in it. */
export function buildIndex(root) {
  const index = {};
  const problems = [];
  for (const type of CONTENT_TYPES) {
    const entries = [];
    for (const file of listContentFiles(root, type)) {
      const rel = path.relative(root, file);
      let parsed;
      try {
        parsed = readContentFile(file);
      } catch (err) {
        problems.push(`${rel}: the front matter can't be read (${String(err.message).split("\n")[0]})`);
        continue;
      }
      const { data, content } = parsed;
      const fileSlug = path.basename(file, ".md");
      const before = problems.length;
      if (typeof data.title !== "string" || !data.title.trim()) problems.push(`${rel}: needs a title`);
      if (typeof data.slug !== "string" || !SLUG.test(data.slug)) {
        problems.push(`${rel}: needs a slug of lowercase words joined by hyphens`);
      } else if (data.slug !== fileSlug) {
        problems.push(`${rel}: its slug "${data.slug}" doesn't match the file name`);
      }
      if (typeof data.description !== "string" || !data.description.trim()) problems.push(`${rel}: needs a description`);
      if (data.featured !== undefined && typeof data.featured !== "boolean") {
        problems.push(`${rel}: featured must be true or false`);
      }
      // `date` is the day the post was first published; `updated`, the day of its last real change.
      // The sitemap and the post's structured data report them to search engines.
      const date = dayOf(data.date);
      const updated = data.updated === undefined ? date : dayOf(data.updated);
      if (!date) problems.push(`${rel}: needs a date, the day it was first published, written YYYY-MM-DD`);
      if (data.updated !== undefined && (!updated || (date && updated < date))) {
        problems.push(`${rel}: updated must be a day written YYYY-MM-DD, no earlier than its date`);
      }
      for (const ref of imageRefs(content)) {
        if (!fs.existsSync(path.join(root, "public", ref))) problems.push(`${rel}: shows ${ref}, which isn't in public/`);
      }
      // A file with problems stays out; any problem also stops the index from being written.
      if (problems.length > before) continue;
      entries.push({
        // Titles stay as written: a stray line break from Notion decides where a post sorts today.
        title: data.title,
        slug: data.slug,
        description: typeof data.description === "string" ? data.description.trim() : data.description,
        featured: data.featured === true,
        date,
        updated,
      });
    }
    index[type] = sortEntries(type, entries);
  }

  let redirects;
  try {
    redirects = readRedirects(root);
  } catch (err) {
    problems.push(`${REDIRECTS_FILE}: can't be read (${String(err.message).split("\n")[0]})`);
  }
  if (redirects) {
    const postUrls = new Set(CONTENT_TYPES.flatMap((type) => index[type].map((entry) => `/${type}/${entry.slug}`)));
    problems.push(...redirectProblems(redirects, postUrls));
  }
  return { index, problems };
}

/** The index as the site reads it: two-space JSON without a trailing newline, as the sync always wrote it. */
export function serializeIndex(index) {
  return JSON.stringify({ notes: index.notes, articles: index.articles }, null, 2);
}

/**
 * Writes content/index.json when it changed, through a temporary file so a
 * crash can't leave half an index. Returns whether the file changed.
 */
export function writeIndex(root, index) {
  const file = path.join(root, "content", "index.json");
  const text = serializeIndex(index);
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return false;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
  return true;
}

export function main(argv, root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")) {
  const { index, problems } = buildIndex(root);
  const counts = `${index.articles.length} articles, ${index.notes.length} notes`;
  if (problems.length) {
    console.error(`Content check failed, so content/index.json was left as it was:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const file = path.join(root, "content", "index.json");
    const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (current !== serializeIndex(index)) {
      console.error(`content/index.json doesn't match the content files (${counts}). Run: npm run content:index`);
      return 1;
    }
    console.log(`Content check passed: ${counts}.`);
    return 0;
  }
  const changed = writeIndex(root, index);
  console.log(`${changed ? "Updated" : "Checked"} content/index.json: ${counts}.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
