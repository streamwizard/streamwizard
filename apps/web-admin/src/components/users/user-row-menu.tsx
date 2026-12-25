"use client";

import Link from "next/link";
import { ArrowUpRight, Plus } from "lucide-react";
import { DropdownMenuItem } from "@repo/ui";
import { RowMenu } from "@/components/shared/row-menu";
import type { UserRow } from "@/components/users/subscriptions/types";
import { useGrantAccess } from "./grant-access";

/** The "more" menu on a row of the users list. */
export function UserRowMenu({ user }: { user: UserRow }) {
  const grant = useGrantAccess();

  return (
    <RowMenu label={user.name}>
      <DropdownMenuItem onSelect={() => grant(user)}>
        <Plus aria-hidden />
        Grant access
      </DropdownMenuItem>
      <DropdownMenuItem asChild>
        <Link href={`/users/${user.id}`}>
          <ArrowUpRight aria-hidden />
          Open
        </Link>
      </DropdownMenuItem>
    </RowMenu>
  );
}
