import { guidSchema } from "@repo/schemas/ids";
import type { Metadata } from "next";
import { Commands } from "@/components/commands/commands";
import { getPageAuthContext } from "@/lib/auth";
import { loadCommandsPage } from "@/server/commands/load";

export const metadata: Metadata = { title: "Commands" };

type CommandsPageProps = { searchParams: Promise<{ workflow?: string | string[] }> };

/** `?workflow=`: opens the window for a new command that starts this workflow (the workflow builder links here). */
export default async function CommandsPage({ searchParams }: CommandsPageProps) {
  const [data, { workflow }] = await Promise.all([getPageAuthContext().then(loadCommandsPage), searchParams]);
  const id = guidSchema.safeParse(workflow).data;
  return <Commands {...data} startWith={data.startable.some((one) => one.id === id) ? id : undefined} />;
}
