"use client";

import { useState } from "react";
import { Button, Input } from "@repo/ui";
import { searchUsersForPalette } from "@/actions/users/search";
import { usePaletteSearch } from "@/hooks/use-palette-search";
import type { PaletteUser } from "@/types/users";

interface AccountPickerProps {
  /** For the label above it. */
  id: string;
  account: PaletteUser | null;
  onChange: (account: PaletteUser | null) => void;
}

/** Finds one StreamWizard account by name, email, Twitch or Discord. */
export function AccountPicker({ id, account, onChange }: AccountPickerProps) {
  const [query, setQuery] = useState("");
  const term = query.trim();
  const { results, failed, searching } = usePaletteSearch(term, searchUsersForPalette);

  if (account) {
    return (
      <div className="flex items-center gap-3 rounded-md border px-3 py-2">
        <AccountName account={account} />
        <Button id={id} variant="ghost" size="sm" className="ml-auto h-11 md:h-8" onClick={() => onChange(null)}>
          Change
        </Button>
      </div>
    );
  }

  const status = searching ? "Searching…" : failed ? "Couldn't search. Try again?" : results.length === 0 ? "No account matches. They need to sign in to StreamWizard once first." : null;
  return (
    <div className="space-y-2">
      <Input
        id={id}
        type="search"
        autoComplete="off"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Name, email, Twitch or Discord"
        className="h-11 md:h-9"
      />
      {term.length >= 2 && (
        <>
          <p role="status" className={status ? "text-sm text-muted-foreground" : "sr-only"}>
            {status ?? `${results.length} found`}
          </p>
          {results.length > 0 && !failed && (
            <ul className="max-h-56 divide-y overflow-y-auto rounded-md border">
              {results.map((result) => (
                <li key={result.id}>
                  <button
                    type="button"
                    className="flex min-h-11 w-full items-center px-3 py-1.5 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                    onClick={() => {
                      onChange(result);
                      setQuery("");
                    }}
                  >
                    <AccountName account={result} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function AccountName({ account }: { account: PaletteUser }) {
  return (
    <span className="min-w-0 text-sm">
      <span className="block truncate font-medium">{account.name}</span>
      {account.email && account.email !== account.name && <span className="block truncate text-xs text-muted-foreground">{account.email}</span>}
    </span>
  );
}
