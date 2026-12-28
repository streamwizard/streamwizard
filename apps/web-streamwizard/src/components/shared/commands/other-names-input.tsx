"use client";

import { Input } from "@repo/ui";
import { FieldError } from "./field-error";

type OtherNamesInputProps = { id: string; value: string; error: string | undefined; onChange(names: string): void };

/** More names for the same command, with a comma between them. */
export function OtherNamesInput({ id, value, error, onChange }: OtherNamesInputProps) {
  return (
    <>
      <Input id={id} className="h-11 md:h-9" value={value} placeholder="Like !links, !insta" autoComplete="off" autoCapitalize="none" onChange={(e) => onChange(e.target.value)} />
      <FieldError>{error}</FieldError>
    </>
  );
}
