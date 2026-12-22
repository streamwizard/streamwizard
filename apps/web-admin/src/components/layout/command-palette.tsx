"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { BookOpen, Box, FileText, Newspaper, Search, Ticket, Trash2, User } from "lucide-react";
import { Button, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, Kbd } from "@repo/ui";
import { recentPostsForPalette, searchPostsForPalette } from "@/actions/cms/search";
import { searchUsersForPalette } from "@/actions/users/search";
import { SearchMatch } from "@/components/shared/search-match";
import { usePaletteSearch } from "@/hooks/use-palette-search";
import { CONTENT_STATUS_LABELS, CONTENT_TYPE_LABELS } from "@/lib/cms/content-types";
import { readRecentPosts } from "@/lib/cms/recent-posts";
import type { PalettePost } from "@/types/cms";
import { navGroups } from "@/lib/nav/nav-config";

// Every page and tab from the nav config, so a new nav entry is searchable for free.
const PAGES = navGroups.flatMap((group) =>
  group.items.flatMap((item) => [
    { href: item.href, label: item.label, group: group.label, icon: item.icon },
    // The first tab is the item itself.
    ...(item.tabs ?? []).slice(1).map((tab) => ({ href: tab.href, label: `${item.label}: ${tab.label}`, group: group.label, icon: item.icon })),
  ]),
);

// Publishing isn't here on purpose: its checks have to be on screen.
const POST_ACTIONS = [
  { href: "/content?new=blog", label: CONTENT_TYPE_LABELS.blog.create, icon: Newspaper },
  { href: "/content?new=guide", label: CONTENT_TYPE_LABELS.guide.create, icon: BookOpen },
  { href: "/content?new=challenge", label: CONTENT_TYPE_LABELS.challenge.create, icon: Box },
  { href: "/content?trash=1", label: "Trash", icon: Trash2 },
];

const TICKET_NUMBER = /^#?(\d{1,7})$/;

function PostItem({ post, value, onSelect }: { post: PalettePost; value: string; onSelect: () => void }) {
  return (
    <CommandItem value={value} onSelect={onSelect}>
      <FileText aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{post.title.trim() || CONTENT_TYPE_LABELS[post.type].untitled}</span>
        {post.match && <SearchMatch match={post.match} className="line-clamp-2" />}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">
        {CONTENT_TYPE_LABELS[post.type].badge} · {CONTENT_STATUS_LABELS[post.status]}
      </span>
    </CommandItem>
  );
}

/**
 * Jump anywhere: a page, a post by anything in it, a ticket by number, a user
 * by name. Ctrl/Cmd+K, or the search button in the header (the only way in on
 * a phone).
 */
export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [recent, setRecent] = useState<PalettePost[]>([]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  // Read again on every open: a title can have changed, or the post is in the trash now.
  useEffect(() => {
    const ids = open ? readRecentPosts() : [];
    if (ids.length === 0) return;
    let stale = false;
    recentPostsForPalette(ids)
      .then((found) => {
        if (!stale && found.data) setRecent(found.data);
      })
      // Only a shortcut, and the request never got through: keep what was there.
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [open]);

  const term = query.trim();
  const posts = usePaletteSearch(term, searchPostsForPalette);
  const users = usePaletteSearch(term, searchUsersForPalette);
  const failed = posts.failed || users.failed;
  const searching = posts.searching || users.searching;

  const go = (href: string) => {
    setOpen(false);
    setQuery("");
    router.push(href);
  };

  const ticketNumber = TICKET_NUMBER.exec(term)?.[1];

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-9 gap-2 px-2.5 text-muted-foreground md:h-8 lg:w-44 lg:justify-start"
        onClick={() => setOpen(true)}
        aria-label="Search pages, posts, users and tickets"
      >
        <Search className="size-4" aria-hidden />
        <span className="hidden lg:inline">Search</span>
        <Kbd className="ml-auto hidden lg:inline-flex">Ctrl K</Kbd>
      </Button>

      <CommandDialog
        open={open}
        onOpenChange={setOpen}
        title="Search"
        description="Go to a page, a post, a user or a ticket."
        // Top-aligned on phones so the list stays above the keyboard.
        className="top-4 translate-y-0 sm:top-[50%] sm:translate-y-[-50%]"
      >
        <CommandInput placeholder="Page, post, user or ticket number" value={query} onValueChange={setQuery} className="text-base md:text-sm" />
        {failed && (
          <p role="status" className="px-4 pt-3 text-sm text-muted-foreground">
            Couldn&apos;t search everything. Try again?
          </p>
        )}
        <CommandList>
          {!failed && (
            <CommandEmpty>
              {searching
                ? "Searching…"
                : "Nothing matches. Try a word from a post, or a user's name, email or Twitch name."}
            </CommandEmpty>
          )}

          {ticketNumber && (
            <CommandGroup heading="Ticket">
              <CommandItem value={`ticket ${ticketNumber} #${ticketNumber}`} onSelect={() => go(`/discord/tickets/${ticketNumber}`)}>
                <Ticket aria-hidden />
                Open ticket #{ticketNumber}
              </CommandItem>
            </CommandGroup>
          )}

          {term === "" && recent.length > 0 && (
            <CommandGroup heading="Recent posts">
              {recent.map((post) => (
                <PostItem key={post.id} post={post} value={`recent ${post.id}`} onSelect={() => go(`/content/${post.id}`)} />
              ))}
            </CommandGroup>
          )}

          {posts.results.length > 0 && (
            <CommandGroup heading="Posts">
              {posts.results.map((post) => (
                // cmdk sorts items by how well the value matches. These all match the same, so the search's order stays.
                <PostItem key={post.id} post={post} value={`${term} ${post.id}`} onSelect={() => go(`/content/${post.id}`)} />
              ))}
            </CommandGroup>
          )}

          {users.results.length > 0 && (
            <CommandGroup heading="Users">
              {users.results.map((user) => (
                // The query is in the value so cmdk's own filter keeps server matches (a Twitch name can match without appearing here).
                <CommandItem key={user.id} value={`user ${user.name} ${user.email ?? ""} ${term}`} onSelect={() => go(`/users/${user.id}`)}>
                  <User aria-hidden />
                  <span className="min-w-0 truncate">{user.name}</span>
                  <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">{user.email}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}

          <CommandGroup heading="Content">
            {POST_ACTIONS.map((action) => (
              <CommandItem key={action.href} value={`${action.label} content posts`} onSelect={() => go(action.href)}>
                <action.icon aria-hidden />
                {action.label}
              </CommandItem>
            ))}
          </CommandGroup>

          <CommandGroup heading="Pages">
            {PAGES.map((page) => (
              <CommandItem key={page.href} value={`${page.label} ${page.group}`} onSelect={() => go(page.href)}>
                <page.icon aria-hidden />
                {page.label}
                <span className="ml-auto text-xs text-muted-foreground">{page.group}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </>
  );
}
