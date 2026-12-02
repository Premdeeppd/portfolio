import type { MetadataRoute } from "next";
import contentIndex from "../../content/index.json";

const baseUrl = "https://www.premdeep.co.in";

// lastModified is the day a page's content last changed, from each post's
// `updated` front matter. Search engines stop trusting a sitemap whose dates move
// on every deploy, so no page gets the build time.
export default function sitemap(): MetadataRoute.Sitemap {
  const notes = contentIndex.notes.map((note) => ({
    url: `${baseUrl}/notes/${note.slug}`,
    lastModified: note.updated,
    changeFrequency: "weekly" as const,
    priority: 0.6,
  }));

  const articles = contentIndex.articles.map((article) => ({
    url: `${baseUrl}/articles/${article.slug}`,
    lastModified: article.updated,
    changeFrequency: "weekly" as const,
    priority: 0.7,
  }));

  // The collection page lists every post, so it changes when the newest one does.
  const newestPost = [...notes, ...articles].map((post) => post.lastModified).sort().at(-1);

  return [
    {
      url: baseUrl,
      changeFrequency: "daily",
      priority: 1.0,
    },
    {
      url: `${baseUrl}/read-with-me`,
      lastModified: newestPost,
      changeFrequency: "daily",
      priority: 0.8,
    },
    ...notes,
    ...articles,
  ];
}
