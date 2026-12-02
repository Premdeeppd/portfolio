import React from "react";
import Link from "next/link";
import contentIndex from "../../content/index.json";

// Featured articles get a direct link from the home page, the page search engines
// visit most, so they're found and recrawled without a detour through /read-with-me.
const featuredArticles = contentIndex.articles.filter((article) => article.featured);

export default function LearnWithMeDiv() {
  return (
    <div className="scroll-mt-28 mx-0 sm:mx-4 flex flex-col items-center bg-brand-peach px-4 py-12 rounded-none sm:px-6 md:px-8 text-center">
      <h2 className="pb-3 text-center text-xl font-semibold leading-snug text-brand-blue sm:pb-4 sm:text-2xl md:text-3xl lg:text-4xl">
        Learn With Me
      </h2>
      <p className="max-w-4xl px-1 py-8 text-center text-base leading-relaxed text-brand-blue sm:px-2 sm:text-lg md:px-4 md:py-10 md:text-xl lg:text-2xl">
        I learn by <b>building, experimenting, and documenting</b> what I discover along the way. There is a collection of the notes and articles I created while exploring new technologies, concepts, and engineering practices. If that sounds useful to you, explore my <b>Learn With Me</b> collection.
      </p>
      {featuredArticles.length > 0 && (
        <div className="mb-4 w-full max-w-4xl text-left">
          <h3 className="mb-4 text-center text-sm font-bold uppercase tracking-wider text-brand-blue/70">
            Featured articles
          </h3>
          <ul className="space-y-4">
            {featuredArticles.map((article) => (
              <li key={article.slug}>
                <Link
                  href={`/articles/${article.slug}`}
                  className="group block bg-brand-blue text-white rounded-none p-4 hover:translate-x-1.5 transition-all duration-300 shadow-md hover:shadow-[0_15px_30px_rgba(2,98,222,0.15)] border border-brand-peach/10"
                >
                  <span className="block text-base sm:text-xl font-bold text-brand-peach group-hover:text-white transition-colors leading-snug">
                    {article.title.trim()}
                  </span>
                  <span className="mt-1 block text-white/80 text-sm leading-relaxed truncate">
                    {article.description.trim()}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Link
        href="/read-with-me"
        className="mt-4 inline-block bg-brand-blue text-brand-peach font-bold px-6 py-3 rounded-none shadow-md hover:scale-105 transition-all duration-300"
      >
        Learn With Me →
      </Link>
    </div>
  );
}
