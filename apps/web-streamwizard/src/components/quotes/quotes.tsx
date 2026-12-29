"use client";

import { Button, Card, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Input } from "@repo/ui";
import { quoteDay } from "@repo/schemas/quotes";
import type { Quote } from "@repo/supabase/queries/quotes/quotes";
import { Plus, Quote as QuoteIcon, SearchX } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { deleteQuote } from "@/actions/commands/quotes";
import { CommandSwitch } from "@/components/shared/commands/command-switch";
import { RowMenu } from "@/components/shared/row-menu";
import { useActionTransition } from "@/hooks/use-action-transition";
import { shownName } from "@/lib/commands/describe";
import { searchQuotes } from "@/lib/commands/quotes";
import type { CommandItem } from "@/server/commands/load";
import { QuoteDialog } from "./quote-dialog";

/** How many are shown at first, and how many more each time. */
const SHOWN = 50;

/** The commands for quotes with the same switch as on the Commands tab. */
function QuoteCommands({ commands }: { commands: CommandItem[] }) {
  const router = useRouter();
  if (commands.length === 0) return null;
  return (
    <Card className="py-0">
      <ul className="divide-y md:flex md:divide-x md:divide-y-0" aria-label="Commands for quotes">
        {commands.map((item) => (
          <li key={item.readyMade?.id} className="flex flex-1 items-center gap-3 p-4">
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-medium [overflow-wrap:anywhere]">{shownName(item.command)}</h2>
              <p className="text-muted-foreground text-sm">{item.readyMade?.description}</p>
              {/* The workflow is made when the command is first switched on. */}
              {item.command.workflowId && (
                <Link
                  href={`/dashboard/workflows/${item.command.workflowId}`}
                  aria-label={`Open workflow of ${shownName(item.command)}`}
                  className="text-muted-foreground hover:text-foreground relative mt-1 inline-block text-xs underline underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3.5"
                >
                  Open workflow
                </Link>
              )}
            </div>
            <CommandSwitch item={item} onIncomplete={() => router.push(`/dashboard/workflows/${item.command.workflowId}`)} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function QuoteRow({ quote, onEdit }: { quote: Quote; onEdit(): void }) {
  const [, startTransition] = useActionTransition();
  const name = `quote #${quote.number}`;
  const remove = () =>
    startTransition(async () => {
      const { error } = await deleteQuote(quote.id);
      if (error) toast.error(error);
    });
  return (
    <li className="flex items-start gap-3 p-4">
      <span className="text-muted-foreground w-12 shrink-0 text-sm tabular-nums">#{quote.number}</span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-sm [overflow-wrap:anywhere]">{quote.text}</p>
        <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">{[quote.game, quoteDay(quote.quoted_on)].filter(Boolean).join(" · ")}</p>
      </div>
      <RowMenu name={name} onEdit={onEdit} remove={{ label: "Delete", title: `Delete ${name}?`, text: "You can't undo this. The other quotes keep their number.", onConfirm: remove }} />
    </li>
  );
}

/** The Quotes tab: what was said on stream, newest first. */
export function Quotes({ quotes, commands }: { quotes: Quote[]; commands: CommandItem[] }) {
  const [editing, setEditing] = useState<{ quote: Quote | null } | null>(null);
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(SHOWN);
  const found = searchQuotes(quotes, search);
  const add = () => setEditing({ quote: null });

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Quotes</h1>
          <p className="text-muted-foreground text-sm">Save the best things said on your stream, and let chat bring them back.</p>
        </div>
        {quotes.length > 0 && (
          <Button className="h-11 md:h-9" onClick={add}>
            <Plus aria-hidden />
            New quote
          </Button>
        )}
      </div>

      <QuoteCommands commands={commands} />

      {quotes.length === 0 ? (
        <Card className="py-0">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <QuoteIcon aria-hidden />
              </EmptyMedia>
              <EmptyTitle>No quotes yet</EmptyTitle>
              <EmptyDescription>Add the first one here, or let your mods do it from chat.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button className="h-11 md:h-9" onClick={add}>
                Add a quote
              </Button>
            </EmptyContent>
          </Empty>
        </Card>
      ) : (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">
              Your quotes <span className="text-muted-foreground text-sm font-normal tabular-nums">{quotes.length}</span>
            </h2>
            <Input
              type="search"
              className="h-11 w-full sm:w-72 md:h-9"
              placeholder="Search a word, game or number"
              aria-label="Search your quotes"
              value={search}
              onChange={({ target }) => {
                setSearch(target.value);
                setShown(SHOWN);
              }}
            />
          </div>
          <Card className="gap-0 overflow-hidden py-0">
            {found.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <SearchX aria-hidden />
                  </EmptyMedia>
                  <EmptyTitle>No quote found</EmptyTitle>
                </EmptyHeader>
                <EmptyContent>
                  <Button variant="outline" className="h-11 md:h-9" onClick={() => setSearch("")}>
                    Show all quotes
                  </Button>
                </EmptyContent>
              </Empty>
            ) : (
              <ul className="divide-y">
                {found.slice(0, shown).map((quote) => (
                  <QuoteRow key={quote.id} quote={quote} onEdit={() => setEditing({ quote })} />
                ))}
              </ul>
            )}
          </Card>
          {found.length > shown && (
            <Button variant="outline" className="h-11 md:h-9" onClick={() => setShown(shown + SHOWN)}>
              Show more
            </Button>
          )}
        </section>
      )}

      {editing && <QuoteDialog quote={editing.quote} onClose={() => setEditing(null)} />}
    </div>
  );
}
