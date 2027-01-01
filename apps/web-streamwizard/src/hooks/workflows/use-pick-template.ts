"use client";

import type { TemplateCard, TemplateDiscord } from "@repo/workflows/templates/template";
import { useState } from "react";
import { createWorkflowFromTemplate } from "@/actions/workflows/manage";
import { browserTimeZone } from "@/lib/workflows/time-zone";
import { useCreateWorkflow } from "./use-create-workflow";

/** What was picked, and the server of the page it was picked on. */
export const templateDiscord = (picked: TemplateDiscord, serverId?: string): TemplateDiscord => (serverId ? { ...picked, serverId } : picked);

/** Makes a ready-made workflow and opens it in the builder. One that posts in Discord asks for a channel first: put `channelDialog` in a `TemplateChannelDialog`. */
export function usePickTemplate(serverId?: string) {
  const { creating, create } = useCreateWorkflow();
  const [asking, setAsking] = useState<TemplateCard | null>(null);
  const make = ({ slug }: TemplateCard, discord: TemplateDiscord) =>
    create(slug, () => createWorkflowFromTemplate(slug, browserTimeZone(), templateDiscord(discord, serverId)));
  return {
    creating,
    pick: (template: TemplateCard) => (template.needsDiscordChannel ? setAsking(template) : make(template, {})),
    channelDialog: {
      template: asking,
      serverId,
      busy: creating !== null,
      onClose: () => setAsking(null),
      onMake: (discord: TemplateDiscord) => asking && make(asking, discord),
    },
  };
}
