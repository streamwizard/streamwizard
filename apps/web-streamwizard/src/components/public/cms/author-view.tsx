import { Globe } from "lucide-react";
import { FaBluesky, FaTwitch, FaXTwitter, FaYoutube } from "react-icons/fa6";
import type { ProfileLink } from "@repo/cms";
import { cmsImageUrl } from "@/lib/cms/images";
import type { AuthorPageData } from "@/lib/cms/list-pages";
import { AuthorAvatar } from "./author-avatar";
import { PostListGrid } from "./post-list-grid";

// Who an author is and everything they have on the site. All of it comes from
// their public profile: the account an author can be linked to isn't readable
// here (see the grants on cms_authors).

const LINK_ICONS = { twitch: FaTwitch, youtube: FaYoutube, x: FaXTwitter, bluesky: FaBluesky, website: Globe };

/** A platform by its name, someone's own site by its address. */
function linkText({ key, label, url }: ProfileLink): string {
  return key === "website" ? new URL(url).hostname.replace(/^www\./, "") : label;
}

export function AuthorView({ author, list, path }: AuthorPageData) {
  const { bio, links } = author.profile;
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="container mx-auto px-4 pt-16 md:pt-20">
        <div className="flex max-w-3xl flex-col gap-6 sm:flex-row sm:gap-8">
          <AuthorAvatar
            name={author.name}
            avatarUrl={author.avatarKey ? cmsImageUrl(author.avatarKey) : null}
            position={author.avatarPosition}
            size={96}
            className="border-border text-3xl"
          />
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <h1 className="text-balance text-4xl font-bold tracking-tight sm:text-5xl">{author.name}</h1>
            {author.roleTitle && <p className="mt-2 text-lg text-muted-foreground">{author.roleTitle}</p>}
            {bio && <p className="mt-5 whitespace-pre-line text-pretty leading-7 text-foreground/80">{bio}</p>}
            {links.length > 0 && (
              <ul className="mt-6 flex flex-wrap gap-2" aria-label={`${author.name} elsewhere`}>
                {links.map((link) => {
                  const Icon = LINK_ICONS[link.key];
                  return (
                    <li key={link.key} className="max-w-full">
                      <a
                        href={link.url}
                        target="_blank"
                        rel="me noopener noreferrer"
                        className="inline-flex min-h-10 max-w-full items-center gap-2 rounded-full border border-border px-4 py-2 text-sm text-foreground/80 transition-colors hover:border-foreground/30 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      >
                        <Icon aria-hidden className="size-4 shrink-0" />
                        {linkText(link)}
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </header>

      <section className="container mx-auto px-4 py-16" aria-labelledby="author-posts">
        <h2 id="author-posts" className="mb-6 text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">
          Written by {author.name}
        </h2>
        <PostListGrid
          list={list}
          path={path}
          label={`Pages with posts by ${author.name}`}
          empty={`Nothing live right now. When ${author.name} publishes something, it shows up here.`}
        />
      </section>
    </div>
  );
}
