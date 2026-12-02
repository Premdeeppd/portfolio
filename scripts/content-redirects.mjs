// Post URLs that moved, and where each one lives now: content/redirects.json.
//
// A post's URL changes with its slug, and a search engine that indexed the old
// URL drops it once it answers 404. So the Notion sync records every rename
// here, next.config.ts serves each entry as a permanent (308) redirect, and the
// content check makes sure no entry hides a post or leads to one that's gone.

import fs from "node:fs";
import path from "node:path";

export const REDIRECTS_FILE = path.join("content", "redirects.json");

/** The redirects under `root`, as { "/notes/old-slug": "/notes/new-slug" }; {} when there is no file. */
export function readRedirects(root) {
  const file = path.join(root, REDIRECTS_FILE);
  if (!fs.existsSync(file)) return {};
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Writes the redirects, sorted by old URL, when they changed. Returns whether the file changed. */
export function writeRedirects(root, redirects) {
  const file = path.join(root, REDIRECTS_FILE);
  const sorted = Object.fromEntries(Object.entries(redirects).sort(([a], [b]) => a.localeCompare(b)));
  const text = `${JSON.stringify(sorted, null, 2)}\n`;
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) return false;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
  return true;
}

/**
 * The redirects once a post moves from the URL `from` to `to`. Old URLs that
 * led to `from` now go straight to `to`, so no visitor follows a chain, and
 * `to` stops being an old URL because a post lives there again.
 */
export function withRedirect(redirects, from, to) {
  const next = {};
  for (const [oldUrl, target] of Object.entries(redirects)) {
    if (oldUrl !== to) next[oldUrl] = target === from ? to : target;
  }
  if (from !== to) next[from] = to;
  return next;
}

/** The redirects without those leading to `url`, for a post that was deleted. */
export function withoutRedirectsTo(redirects, url) {
  return Object.fromEntries(Object.entries(redirects).filter(([, target]) => target !== url));
}

/** Everything wrong with `redirects`, given the set of URLs that have a post. */
export function redirectProblems(redirects, postUrls) {
  if (!redirects || typeof redirects !== "object" || Array.isArray(redirects)) {
    return [`${REDIRECTS_FILE}: must map each old URL to a post's URL, like { "/notes/old": "/notes/new" }`];
  }
  const problems = [];
  for (const [oldUrl, target] of Object.entries(redirects)) {
    if (!oldUrl.startsWith("/") || typeof target !== "string" || !target.startsWith("/")) {
      problems.push(`${REDIRECTS_FILE}: "${oldUrl}" needs to map one path starting with / to another`);
    } else if (postUrls.has(oldUrl)) {
      problems.push(`${REDIRECTS_FILE}: ${oldUrl} is a post again, so it can't redirect to ${target}; remove that entry`);
    } else if (!postUrls.has(target)) {
      problems.push(`${REDIRECTS_FILE}: ${oldUrl} leads to ${target}, which isn't a post; point it at one or remove it`);
    }
  }
  return problems;
}
