# Prem Deep — Developer Portfolio & Technical Publishing Hub

Personal developer portfolio, technical notes database, and article publishing platform built with **Next.js 16**, **React 19**, **Tailwind CSS v4**, and **Notion CMS integration**.

Live Site: [premdeep.co.in](https://www.premdeep.co.in)

---

## Architecture & Data Flow

Content is authored directly in Notion databases and synchronized into local Markdown & JSON files during build time or via script automation.

```text
┌──────────────────────────────────────────────────────────────────────────┐
│                          Notion CMS Workspace                            │
│    [Notion Articles Database]        [Notion Notes Database]             │
└────────────────────────────────────┬─────────────────────────────────────┘
                                     │ (Notion API Token)
                                     ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                          Sync & Build Engine                             │
│  • scripts/notion-sync.js (Incremental Cache: .sync-cache.json)          │
│  ├── content/articles/ & content/notes/ (*.md)                           │
│  └── public/images/notion/ (Downloaded Assets)                           │
└────────────────────────────────────┬─────────────────────────────────────┘
                                     │
                                     ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                        Next.js 16 App Router                             │
│  ├── src/app/page.tsx                                                    │
│  ├── src/app/read-with-me/page.tsx                                       │
│  ├── src/app/articles/[slug]/page.tsx                                    │
│  ├── src/app/notes/[slug]/page.tsx                                       │
│  └── src/components/MarkdownRenderer.tsx                                │
└────────────────────────────────────┬─────────────────────────────────────┘
                                     │
                                     ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                           Vercel Platform                                │
│  • Vercel Edge Network                                                   │
│  • @vercel/analytics                                                     │
└──────────────────────────────────────────────────────────────────────────┘
```

---

## Key Features

- **Automated Notion CMS Sync**: Custom incremental sync engine (`scripts/notion-sync.js`) converts Notion blocks into clean Markdown and downloads referenced images locally.
- **Modern Tech Stack**: Powered by Next.js 16 (App Router), React 19, TypeScript, and Tailwind CSS v4.
- **Rich Markdown Engine**: Integrated support for code syntax highlighting (`highlight.js`), Mermaid diagrams, custom table of contents (`DocumentOutline.tsx`), and GFM tables (`remark-gfm`).
- **Interactive Portfolio UI**: Project showcases (`src/data/projects.ts`), animated skills matrix (`SkillDiv.tsx`), learning logs (`LearnWithMeDiv.tsx`), and social links.
- **SEO & OpenGraph Optimization**: Structured JSON-LD schema markup (`schema.org`), dynamic sitemap generator (`sitemap.ts`), and dynamic OpenGraph image generator.

---

## Tech Stack

| Category | Technology |
| :--- | :--- |
| **Framework & Core** | [Next.js 16](https://nextjs.org/) (App Router), [React 19](https://react.dev/), [TypeScript 5](https://www.typescriptlang.org/) |
| **Styling & Fonts** | [Tailwind CSS v4](https://tailwindcss.com/), `@fontsource/outfit` |
| **CMS & Content Engine** | [Notion API SDK](https://github.com/matsuikou/notion-to-md) (`@notionhq/client`), `notion-to-md`, `gray-matter` |
| **Markdown Rendering** | `react-markdown`, `remark-gfm`, `highlight.js`, `mermaid` |
| **Analytics & Deployment** | [Vercel](https://vercel.com/), `@vercel/analytics` |

---

## NPM Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Rebuilds `content/index.json`, then starts the Next.js development server. |
| `npm run build` | Checks the content and rebuilds `content/index.json`, then builds for production. A content problem fails the build. |
| `npm run start` | Launches the built production server locally. |
| `npm run sync` | Runs `scripts/notion-sync.js` to sync content from Notion. |
| `npm run sync:dry` | Reads Notion and prints what the sync would change, without writing anything. |
| `npm run content:index` | Checks the content and rebuilds `content/index.json` from the Markdown files. |
| `npm run content:check` | Checks the content and fails if `content/index.json` is out of date. |
| `npm run test:content` | Tests the content index and the sync's ownership rules. |
| `npm run lint` | Executes ESLint to check for code quality issues. |

---

## Notion CMS Integration Guide

To connect your own Notion databases:

1. Create a Notion Integration at [notion.so/my-integrations](https://www.notion.so/my-integrations) and copy the Secret Token to `NOTION_TOKEN`.
2. Create Notion databases for **Articles** and **Notes**, and share both databases with your integration connection.
3. Set `NOTION_ARTICLES_PARENT_ID` and `NOTION_NOTES_PARENT_ID` to your respective Notion database IDs (found in the database page URL).
4. Run `npm run sync` to populate `content/articles` and `content/notes`.

### Posts written outside Notion

`content/index.json` is built from the Markdown files themselves (`scripts/content-index.mjs`), so every file in `content/articles` and `content/notes` is listed, whether the sync wrote it or not. To add a post by hand, put `content/articles/<slug>.md` in place with `title`, `slug`, `description`, `featured`, `date` and `source: "local"` in its front matter, and any images under `public/content-images/articles/`.

### Dates

Every post needs `date`, the day it was first published, written `YYYY-MM-DD`. An optional `updated` (same format, no earlier than `date`) is the day of its last real change, and defaults to `date`. The sitemap's `lastmod` and each post's structured data come from these, so change `updated` only when the content changes. The sync keeps a page's `date` and sets `updated` from the page's last edit in Notion; a page synced for the first time is dated that day.

### Redirects

`content/redirects.json` maps old post URLs to where each post lives now, and `next.config.ts` serves every entry as a permanent (308) redirect, so a renamed post keeps the visitors and search ranking of its old URL. The sync adds an entry whenever a page's slug changes, and drops entries that lead to a page deleted from Notion. To rename a local post, add the entry by hand: `"/articles/old-slug": "/articles/new-slug"`. The content check fails if an entry leads to a URL with no post, or if an old URL has a post again.

The sync stamps the Notion page id (`notionId`) into every file it writes, and it only overwrites or deletes a file it owns. It never touches a file marked `source: "local"`; if a Notion page's slug matches a local post, that page isn't synced and the sync exits with an error naming both. A page that fails to download keeps its previous file, and the sync reports it and exits with an error at the end.
