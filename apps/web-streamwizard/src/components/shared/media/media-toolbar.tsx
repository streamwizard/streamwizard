"use client";

import type { ReactNode } from "react";
import { Search, X } from "lucide-react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  ToggleGroup,
  ToggleGroupItem,
} from "@repo/ui";
import { MEDIA_SORTS, MEDIA_TYPES, type MediaSort, type MediaType } from "@/lib/media/library";
import { isMediaSort } from "@/lib/media/library-preferences";

interface MediaToolbarProps {
  query: string;
  onQuery: (query: string) => void;
  /** Left out where only one type can be picked. */
  type?: MediaType;
  onType?: (type: MediaType) => void;
  sort: MediaSort;
  onSort: (sort: MediaSort) => void;
  children?: ReactNode;
}

/** Search, type and order for the files of the media library. */
export function MediaToolbar({ query, onQuery, type, onType, sort, onSort, children }: MediaToolbarProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <InputGroup className="h-11 w-full md:h-9 md:w-64">
        <InputGroupAddon>
          <Search />
        </InputGroupAddon>
        <InputGroupInput
          aria-label="Search all folders"
          placeholder="Search all folders"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
        />
        {query && (
          <InputGroupAddon align="inline-end">
            <InputGroupButton size="icon-xs" aria-label="Clear search" onClick={() => onQuery("")}>
              <X />
            </InputGroupButton>
          </InputGroupAddon>
        )}
      </InputGroup>
      {onType && (
        <ToggleGroup
          type="single"
          variant="outline"
          aria-label="Type of file"
          value={type}
          // Pressing the one that is on would leave none.
          onValueChange={(value) => value && onType(value as MediaType)}
          className="w-full md:w-fit"
        >
          {MEDIA_TYPES.map((option) => (
            <ToggleGroupItem key={option.key} value={option.key} className="h-11 flex-1 px-2 md:h-9 md:px-3">
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
      <div className="flex flex-1 items-center justify-end gap-1">
        <Select value={sort} onValueChange={(value) => isMediaSort(value) && onSort(value)}>
          <SelectTrigger aria-label="Sort files" className="mr-auto w-32 data-[size=default]:h-11 md:mr-0 md:data-[size=default]:h-9">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MEDIA_SORTS.map((option) => (
              <SelectItem key={option.key} value={option.key}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {children}
      </div>
    </div>
  );
}
