"use client";

import useSWR from "swr";
import { listMentionableAdminsAction } from "@/actions/cms/people";
import type { CmsMentionOption } from "@/types/cms";

const NOBODY: CmsMentionOption[] = [];

async function loadAdmins(): Promise<CmsMentionOption[]> {
  const { error, admins } = await listMentionableAdminsAction();
  if (error) throw new Error(error);
  return admins;
}

/** The other admins by name, asked for once `needed`. `asked` is true when there is an answer, also when it failed. */
export function useMentionableAdmins(needed: boolean): { admins: CmsMentionOption[]; asked: boolean } {
  const { data, error } = useSWR(needed ? "cms-mentionable-admins" : null, loadAdmins, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  return { admins: data ?? NOBODY, asked: data !== undefined || error !== undefined };
}
