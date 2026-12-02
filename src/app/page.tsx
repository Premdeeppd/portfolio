import type { Metadata } from "next";
import HeroDiv from "@/components/HeroDiv";
import ExperienceDiv from "@/components/ExperienceDiv";
import ProjectDiv from "@/components/ProjectDiv";
import ContributionsDiv from "@/components/ContributionsDiv";
import LearnWithMeDiv from "@/components/LearnWithMeDiv";
import SocialDiv from "@/components/SocialDiv";
import SkillDiv from "@/components/SkillDiv";

// The rest of the home page's metadata comes from the root layout.
export const metadata: Metadata = {
  alternates: {
    canonical: "/",
  },
};

export default function Home() {
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Person",
        "@id": "https://www.premdeep.co.in/#person",
        "name": "Prem Deep",
        "jobTitle": "Software Developer",
        "alumniOf": {
          "@type": "CollegeOrUniversity",
          "name": "IIT Roorkee"
        },
        "url": "https://www.premdeep.co.in"
      },
      {
        "@type": "WebSite",
        "@id": "https://www.premdeep.co.in/#website",
        "url": "https://www.premdeep.co.in",
        "name": "Prem - Portfolio, articles, and notes",
        "description": "ROXC | Turing | IIT Roorkee",
        "author": {
          "@id": "https://www.premdeep.co.in/#person"
        }
      },
      {
        "@type": "ItemList",
        "@id": "https://www.premdeep.co.in/#sitenavigation",
        "name": "Primary Navigation",
        "itemListElement": [
          {
            "@type": "SiteNavigationElement",
            "position": 1,
            "name": "Home",
            "url": "https://www.premdeep.co.in/"
          },
          {
            "@type": "SiteNavigationElement",
            "position": 2,
            "name": "Learn with Me",
            "url": "https://www.premdeep.co.in/read-with-me"
          },
          {
            "@type": "SiteNavigationElement",
            "position": 3,
            "name": "Technical Notes",
            "url": "https://www.premdeep.co.in/read-with-me#notes"
          },
          {
            "@type": "SiteNavigationElement",
            "position": 4,
            "name": "Articles",
            "url": "https://www.premdeep.co.in/read-with-me#articles"
          },
          {
            "@type": "SiteNavigationElement",
            "position": 5,
            "name": "Contact",
            "url": "https://www.premdeep.co.in/#contact"
          }
        ]
      }
    ]
  };

  return (
    <div className="Home">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <HeroDiv />
      <ExperienceDiv />
      <ProjectDiv />
      <ContributionsDiv />
      <LearnWithMeDiv />
      <SocialDiv />
      <SkillDiv />
    </div>
  );
}
