import { Client } from "@notionhq/client";
import { NotionToMarkdown } from "notion-to-md";
import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { canSyncDelete, canSyncWrite, dayOf, filesShowingImage, readContentFile } from "./content-files.mjs";
import { buildIndex, writeIndex } from "./content-index.mjs";
import { readRedirects, withRedirect, withoutRedirectsTo, writeRedirects } from "./content-redirects.mjs";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");

// Ensure Notion client can be initialized
const token = process.env.NOTION_TOKEN ? process.env.NOTION_TOKEN.trim() : null;
const notesParentId = process.env.NOTION_NOTES_PARENT_ID ? process.env.NOTION_NOTES_PARENT_ID.trim() : null;
const articlesParentId = process.env.NOTION_ARTICLES_PARENT_ID ? process.env.NOTION_ARTICLES_PARENT_ID.trim() : null;

if (!token) {
  console.warn("WARNING: NOTION_TOKEN is not defined in the environment. Sync will fail if run.");
}

const notion = token ? new Client({ auth: token }) : null;
const n2m = notion ? new NotionToMarkdown({ notionClient: notion }) : null;

// --force (or --clean) ignores the cache and renders every page again.
// --dry-run reads Notion and prints what would change, without writing anything.
const args = process.argv.slice(2);
const forceSync = args.includes("--force") || args.includes("--clean");
const dryRun = args.includes("--dry-run");

const cachePath = path.join(projectRoot, "content", ".sync-cache.json");

let syncCache = {};
if (fs.existsSync(cachePath) && !forceSync) {
  try {
    syncCache = JSON.parse(fs.readFileSync(cachePath, "utf-8"));
  } catch (err) {
    console.warn("Warning: Failed to parse sync cache, starting fresh.", err.message);
  }
}

// Old post URLs and where they moved (content/redirects.json). A renamed page adds one, so its old URL keeps working.
let redirects;
try {
  redirects = readRedirects(projectRoot);
} catch (err) {
  console.error(`content/redirects.json can't be read: ${err.message}`);
  process.exit(1);
}

// The day a page is first written, in UTC like Notion's own timestamps.
const today = new Date().toISOString().slice(0, 10);

// Pages that couldn't be synced. Each keeps its previous files, and the sync exits with an error at the end.
const failures = [];

// Helper to slugify titles
function slugify(text) {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-") // Replace spaces with -
    .replace(/[^\w\-]+/g, "") // Remove all non-word chars
    .replace(/\-\-+/g, "-"); // Replace multiple - with single -
}

const rel = (file) => path.relative(projectRoot, file);

// Writes through a temporary file, so a crash never leaves half a file behind.
function writeFileAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function removeFile(file, what) {
  if (!fs.existsSync(file)) return;
  if (dryRun) {
    console.log(`Would delete ${what}: ${rel(file)}`);
    return;
  }
  try {
    fs.unlinkSync(file);
    console.log(`Deleted ${what}: ${rel(file)}`);
  } catch (err) {
    console.error(`Failed to delete ${what} ${rel(file)}:`, err.message);
  }
}

// Deletes the images an old version of a page showed, except those in `keep` and
// those another content file (other than the files in `except`) still shows.
function removeImages(imageUrls, keep, except) {
  for (const imgUrl of imageUrls || []) {
    if (keep.includes(imgUrl)) continue;
    const users = filesShowingImage(projectRoot, imgUrl, except);
    if (users.length) {
      console.log(`Keeping ${imgUrl}: ${users.map(rel).join(", ")} still shows it.`);
      continue;
    }
    const cleanRelativePath = imgUrl.replace(/^\/content-images\//, "");
    removeFile(path.join(projectRoot, "public", "content-images", cleanRelativePath), "image");
  }
}

// Notion errors that retrying won't fix.
const PERMANENT_ERRORS = new Set([
  "object_not_found",
  "unauthorized",
  "restricted_resource",
  "validation_error",
  "invalid_request",
  "invalid_request_url",
  "invalid_json",
]);

// Runs a Notion or network call, retrying twice with backoff on errors that may pass
// (rate limits, timeouts, 5xx), so one bad moment doesn't fail the whole sync.
async function withRetry(what, fn, attempts = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= attempts || PERMANENT_ERRORS.has(err && err.code)) throw err;
      const wait = 1000 * 2 ** (attempt - 1);
      console.warn(`${what} failed (${(err && (err.code || err.message)) || err}); retrying in ${wait / 1000}s...`);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

// Downloads an image into memory, so nothing is written until every image of a page has arrived.
async function downloadImage(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} for an image`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) throw new Error("an image download came back empty");
  return bytes;
}

// Helper to resolve title from Notion page properties
function getPageTitle(page) {
  if (!page.properties) return "Untitled";
  const titleProp = Object.values(page.properties).find((prop) => prop.type === "title");
  if (titleProp && titleProp.title && titleProp.title.length > 0) {
    return titleProp.title.map((t) => t.plain_text).join("");
  }
  return "Untitled";
}

// Extract generic property helper for Databases
function getProperty(properties, name) {
  if (!properties || !properties[name]) return null;
  const prop = properties[name];
  if (prop.type === "rich_text" && prop.rich_text.length > 0) {
    return prop.rich_text.map((t) => t.plain_text).join("");
  }
  if (prop.type === "title" && prop.title.length > 0) {
    return prop.title.map((t) => t.plain_text).join("");
  }
  if (prop.type === "checkbox") {
    return prop.checkbox;
  }
  if (prop.type === "select" && prop.select) {
    return prop.select.name;
  }
  if (prop.type === "multi_select" && prop.multi_select) {
    return prop.multi_select.map((s) => s.name);
  }
  if (prop.type === "date" && prop.date) {
    return prop.date.start;
  }
  return null;
}

// Every result of a paginated Notion endpoint. One call returns at most 100, and a
// page missing from the list would look deleted to the cleanup in syncType.
async function collectAll(what, fetchPage) {
  const results = [];
  let cursor = null;
  do {
    const response = await withRetry(what, () => fetchPage(cursor ? { start_cursor: cursor } : {}));
    results.push(...response.results);
    cursor = response.has_more ? response.next_cursor : null;
  } while (cursor);
  return results;
}

const queryDataSource = (id) =>
  collectAll(`Querying ${id}`, (page) => notion.dataSources.query({ data_source_id: id, ...page }));
const listChildren = (id) =>
  collectAll(`Listing the blocks of ${id}`, (page) => notion.blocks.children.list({ block_id: id, ...page }));

function toPage(page) {
  return {
    id: page.id,
    title: getPageTitle(page),
    properties: page.properties,
    created_time: page.created_time,
    last_edited_time: page.last_edited_time,
  };
}

// Main page getter that supports both database query and block child page lookup.
// It returns every page or throws: a partial list would make the missing pages look deleted.
async function getPages(parentId) {
  if (!notion) throw new Error("Notion client not initialized. Check NOTION_TOKEN.");

  let dbError = null;
  try {
    // 1. Try querying directly as a database first
    return (await queryDataSource(parentId)).map(toPage);
  } catch (err) {
    dbError = err;
  }

  // 2. Fallback: Fetch child blocks of the parent ID
  let children;
  try {
    children = await listChildren(parentId);
  } catch (pageError) {
    throw new Error(
      `Could not access Notion ID "${parentId}".\n` +
      `  - Database Query Error: ${dbError.message}\n` +
      `  - Page Blocks Query Error: ${pageError.message}\n\n` +
      `Please ensure that:\n` +
      `1. The ID in your .env file is correct.\n` +
      `2. You have shared the database or page in Notion with your integration connection (named "PortfolioArticleLink").`
    );
  }

  // 3. Scan for inline databases inside the parent page
  const childDatabases = children.filter((block) => block.type === "child_database");
  if (childDatabases.length > 0) {
    const dbId = childDatabases[0].id;
    console.log(`Found inline database "${childDatabases[0].child_database.title}" (${dbId}) inside page ${parentId}. Querying database...`);
    try {
      return (await queryDataSource(dbId)).map(toPage);
    } catch (inlineDbErr) {
      throw new Error(
        `Failed to query inline database "${childDatabases[0].child_database.title}" (${dbId}): ${inlineDbErr.message}\n` +
        `Make sure you have shared this specific inline database with your connection (named "PortfolioArticleLink").`
      );
    }
  }

  // 4. Fallback: Treat as a page containing nested sub-pages
  const childPages = children.filter((block) => block.type === "child_page");
  console.log(`Parent ID ${parentId} is not a database. Treating as a page and found ${childPages.length} nested child pages.`);

  const pages = [];
  for (const block of childPages) {
    try {
      const page = await withRetry(`Reading child page ${block.id}`, () => notion.pages.retrieve({ page_id: block.id }));
      pages.push({ ...toPage(page), title: block.child_page.title });
    } catch (e) {
      throw new Error(`Could not read child page ${block.id} (${e.message}). Stopping, so it isn't mistaken for a deleted page.`);
    }
  }
  return pages;
}

function slugOf(page) {
  const rawSlug = getProperty(page.properties, "slug") || getProperty(page.properties, "Slug");
  return rawSlug ? slugify(rawSlug) : slugify(page.title);
}

async function syncType(type, parentId) {
  if (!parentId) {
    console.log(`No parent ID defined for ${type}, skipping.`);
    return;
  }

  const outputDir = path.join(projectRoot, "content", type);
  const imagesDir = path.join(projectRoot, "public", "content-images", type);

  if (!dryRun) {
    fs.mkdirSync(outputDir, { recursive: true });
    fs.mkdirSync(imagesDir, { recursive: true });
  }

  console.log(`Fetching ${type} from Notion...`);
  const pages = await getPages(parentId);
  console.log(`Found ${pages.length} pages/items in ${type}.`);

  const currentSyncPageIds = new Set(pages.map((p) => p.id));

  // Clean up files for pages removed from Notion. The list above is complete, so a page
  // missing from it really is gone, and a file is deleted only if that page wrote it.
  for (const pageId of Object.keys(syncCache)) {
    const cachedPage = syncCache[pageId];
    if (cachedPage.type !== type || currentSyncPageIds.has(pageId)) continue;
    console.log(`Page "${cachedPage.title}" (${pageId}) is no longer in Notion. Cleaning up its files...`);
    const oldFilePath = path.join(outputDir, `${cachedPage.slug}.md`);
    const owned = canSyncDelete(readContentFile(oldFilePath), pageId);
    if (owned) {
      removeFile(oldFilePath, "file");
      // The post is gone, so old URLs that led to it stop redirecting.
      redirects = withoutRedirectsTo(redirects, `/${type}/${cachedPage.slug}`);
    } else if (fs.existsSync(oldFilePath)) console.log(`Keeping ${rel(oldFilePath)}: another page or a local post owns it now.`);
    removeImages(cachedPage.images, [], owned ? [oldFilePath] : []);
    delete syncCache[pageId];
  }

  // Two pages with one slug would write the same file; neither is synced until one is renamed.
  const pagesBySlug = new Map();
  for (const page of pages) {
    const slug = slugOf(page);
    pagesBySlug.set(slug, [...(pagesBySlug.get(slug) || []), page]);
  }

  for (const page of pages) {
    const label = `${type} "${page.title}" (${page.id})`;
    try {
      const slug = slugOf(page);
      if (!slug) throw new Error("its title makes an empty slug; give the page a Slug property");
      const sharing = pagesBySlug.get(slug);
      if (sharing.length > 1) {
        throw new Error(`${sharing.length} Notion pages share the slug "${slug}": ${sharing.map((p) => `"${p.title}"`).join(", ")}`);
      }
      const outputFilePath = path.join(outputDir, `${slug}.md`);

      const cached = syncCache[page.id];
      const isUnchanged = cached &&
                          cached.last_edited_time === page.last_edited_time &&
                          cached.slug === slug &&
                          cached.type === type &&
                          fs.existsSync(outputFilePath);

      if (isUnchanged) {
        console.log(`Skipping unchanged ${type}: "${page.title}" (using cache).`);
        continue;
      }

      // Never write over a local post, or a file another Notion page owns.
      const existing = readContentFile(outputFilePath);
      const allowed = canSyncWrite(existing, page.id);
      if (!allowed.ok) {
        throw new Error(`${rel(outputFilePath)} can't be written: ${allowed.reason}. Give the Notion page another slug.`);
      }

      console.log(`Processing ${type}: "${page.title}" (${page.id})...`);

      const rawDescription = getProperty(page.properties, "description") || getProperty(page.properties, "Description");
      const featuredValue = getProperty(page.properties, "featured") || getProperty(page.properties, "Featured") || false;
      const featured = featuredValue === true || featuredValue === "true";

      // Fetch markdown from Notion
      const mdblocks = await withRetry(`Reading "${page.title}"`, () => n2m.pageToMarkdown(page.id));
      let markdownContent = n2m.toMarkdownString(mdblocks).parent;

      // Extract first callout or paragraph for description if not set in properties
      let description = rawDescription || "";
      if (!description) {
        // Find first paragraph or callout block to use as description
        const textBlocks = mdblocks.filter(b => b.type === "paragraph" || b.type === "callout");
        if (textBlocks.length > 0) {
          const firstBlock = textBlocks[0];
          const rawText = firstBlock.parent || "";
          description = rawText
            .replace(/[#*`_\[\]]/g, "") // Strip simple markdown formatting
            .substring(0, 160)
            .trim();
        }
        if (!description) {
          description = `Personal knowledge reference note on ${page.title}.`;
        }
      }
      description = description.trim();

      // Download every image before writing anything. Notion's image links expire after an
      // hour, so a page whose images can't all be saved keeps its previous version instead.
      const imageUrls = [...new Set([...markdownContent.matchAll(/!\[(.*?)\]\((https?:\/\/.*?)\)/g)].map((m) => m[2]))];
      const images = [];
      for (const [i, imageUrl] of imageUrls.entries()) {
        const cleanUrl = imageUrl.split("?")[0];
        let ext = path.extname(cleanUrl) || ".png";
        if (![".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"].includes(ext.toLowerCase())) {
          ext = ".png";
        }
        const imageFilename = `${slug}-${i + 1}${ext}`;
        images.push({
          imageUrl,
          file: path.join(imagesDir, imageFilename),
          relativeUrl: `/content-images/${type}/${imageFilename}`,
          bytes: dryRun ? null : await withRetry(`Downloading an image of "${page.title}"`, () => downloadImage(imageUrl)),
        });
      }
      for (const image of images) {
        markdownContent = markdownContent.split(image.imageUrl).join(image.relativeUrl);
      }
      const downloadedImages = images.map((image) => image.relativeUrl);

      // A post keeps the day it was first published, from its file (under the old slug if it was renamed);
      // a new one is published today. `updated` is the day of Notion's last edit, never before `date`.
      const oldFile = cached && cached.slug !== slug ? readContentFile(path.join(outputDir, `${cached.slug}.md`)) : null;
      const earlier = existing || (canSyncDelete(oldFile, page.id) ? oldFile : null);
      const date = dayOf(earlier && earlier.data.date) || today;
      const edited = String(page.last_edited_time || "").slice(0, 10);
      const updated = dayOf(edited) && edited > date ? edited : date;

      // Front matter values are JSON strings, which YAML reads back exactly. notionId marks the file as this page's.
      const frontMatter = [
        "---",
        `title: ${JSON.stringify(page.title)}`,
        `slug: ${JSON.stringify(slug)}`,
        `description: ${JSON.stringify(description)}`,
        `featured: ${featured}`,
        `date: ${JSON.stringify(date)}`,
        `updated: ${JSON.stringify(updated)}`,
        `notionId: ${JSON.stringify(page.id)}`,
        "---",
        "",
        "",
      ].join("\n");

      if (dryRun) {
        console.log(`Would write ${rel(outputFilePath)}${images.length ? ` and ${images.length} image(s)` : ""}.`);
      } else {
        for (const image of images) writeFileAtomic(image.file, image.bytes);
        writeFileAtomic(outputFilePath, frontMatter + markdownContent);
        console.log(`Saved Markdown file to ${outputFilePath}`);
      }

      // Now that the new version is in place, remove the file under an old slug and the images it no longer shows.
      const replaced = [outputFilePath];
      if (cached && cached.slug !== slug) {
        const oldFilePath = path.join(outputDir, `${cached.slug}.md`);
        console.log(`Slug for page "${page.title}" changed from "${cached.slug}" to "${slug}".`);
        // A file that's already gone was this page's too (a run stopped after deleting it).
        if (!oldFile || canSyncDelete(oldFile, page.id)) {
          removeFile(oldFilePath, "file under the old slug");
          replaced.push(oldFilePath);
          redirects = withRedirect(redirects, `/${type}/${cached.slug}`, `/${type}/${slug}`);
          console.log(`${dryRun ? "Would redirect" : "Redirecting"} /${type}/${cached.slug} to /${type}/${slug}.`);
        }
      }
      if (cached) removeImages(cached.images, downloadedImages, replaced);

      if (!dryRun) {
        syncCache[page.id] = {
          last_edited_time: page.last_edited_time,
          slug,
          title: page.title,
          description,
          featured,
          type,
          images: downloadedImages,
        };
      }
    } catch (pageErr) {
      console.error(`Could not sync ${label}: ${pageErr.message}`);
      failures.push(`${label}: ${pageErr.message}`);
    }
  }
}

async function startSync() {
  if (!token) {
    console.error("ERROR: Cannot start sync without NOTION_TOKEN in environment.");
    process.exit(1);
  }

  console.log(`Starting Notion Synchronization${dryRun ? " (dry run: nothing will be written)" : ""}...`);

  try {
    await syncType("notes", notesParentId);
    await syncType("articles", articlesParentId);
  } catch (err) {
    console.error("Notion synchronization failed:", err);
    process.exit(1);
  }

  // The redirects go first: the content check below reads them from disk.
  if (!dryRun && writeRedirects(projectRoot, redirects)) console.log("Updated content/redirects.json.");

  // The index lists every content file, whoever wrote it, so posts added by hand stay listed.
  const { index, problems } = buildIndex(projectRoot);
  const counts = `${index.articles.length} articles, ${index.notes.length} notes`;
  if (problems.length) {
    console.error(`Content check failed, so content/index.json was left as it was:\n  ${problems.join("\n  ")}`);
    failures.push(`the content check found ${problems.length} problem(s), listed above`);
  } else if (dryRun) {
    console.log(`Would list ${counts} in content/index.json.`);
  } else {
    console.log(`${writeIndex(projectRoot, index) ? "Updated" : "Checked"} content/index.json: ${counts}.`);
  }

  if (!dryRun) {
    writeFileAtomic(cachePath, JSON.stringify(syncCache, null, 2));
    console.log(`Saved sync cache to ${cachePath}`);
  }

  if (failures.length) {
    console.error(`\n${failures.length} item(s) were not synced, and each kept its previous files:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log(dryRun ? "Dry run complete: nothing was written." : "Synchronization complete successfully!");
}

startSync();
