"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Send } from "lucide-react";
import { Button, Card, Label } from "@repo/ui";
import { SERVER_TICKET_CATEGORIES } from "@repo/supabase/queries/tickets/server-defaults";
import { setUpDiscordTickets } from "@/actions/discord/tickets";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { GivenRoleWarnings } from "@/components/discord/parts/given-roles";
import { MoreOptions } from "@/components/discord/rooms/more-options";
import { StaffRolePicker } from "@/components/discord/rooms/staff-role-pickers";
import { useActionTransition } from "@/hooks/use-action-transition";
import { FIRST_PANEL } from "@/lib/discord/tickets/panel";
import { PanelPreview } from "./panel-preview";

interface TicketSetUpProps {
  guildId: string;
  /** What a set-up that broke off already saved. */
  started: { staffRoleId: string | null; discordCategoryId: string | null };
}

const LOST_ANSWER = "StreamWizard didn't answer. Reload the page to see how far it got before you try again.";

/** Tickets for the first time: who answers, which channel, and post. Everything else has a good start. */
export function TicketSetUp({ guildId, started }: TicketSetUpProps) {
  const [staffRoleId, setStaffRoleId] = useState(started.staffRoleId);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [discordCategoryId, setDiscordCategoryId] = useState(started.discordCategoryId);
  const [showPlace, setShowPlace] = useState(started.discordCategoryId !== null);
  const [pending, startTransition] = useActionTransition();

  const post = () =>
    startTransition(async () => {
      const answer = await setUpDiscordTickets({ guildId, staffRoleId: staffRoleId ?? "", channelId: channelId ?? "", discordCategoryId });
      if (!answer.success) {
        toast.error(answer.error, { duration: 10_000 });
        // The bot may not be allowed to make a category, and then they have to pick one.
        setShowPlace(true);
      } else if (answer.notPosted) toast.error(`Tickets are on, but the panel isn't in Discord yet. ${answer.notPosted}`, { duration: 10_000 });
      else toast.success("Tickets are on, and the panel is in your channel.");
    }, LOST_ANSWER);

  return (
    <Card className="max-w-3xl gap-5 p-4">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">Set up tickets</h2>
        <p className="text-muted-foreground text-sm" data-record="true">
          {"The bot posts a message with a button. Whoever presses it gets a private channel with your team, and you close it when you're done."}
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="ticket-staff">Who answers tickets?</Label>
        <StaffRolePicker id="ticket-staff" value={staffRoleId} onChange={setStaffRoleId} disabled={pending} />
        <p className="text-muted-foreground text-sm">Everybody with this role sees every ticket. Your mod role, for example.</p>
        <GivenRoleWarnings of="tickets" picked={staffRoleId ? [staffRoleId] : []} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="ticket-channel">Where can people open one?</Label>
        <ChannelPicker id="ticket-channel" value={channelId} onChange={setChannelId} disabled={pending} />
        <p className="text-muted-foreground text-sm">Pick a channel your members can see. The message goes there.</p>
      </div>
      <MoreOptions key={String(showPlace)} open={showPlace}>
        <div className="space-y-2">
          <Label htmlFor="ticket-category">Where do the ticket channels go?</Label>
          <ChannelPicker id="ticket-category" kinds={["category"]} value={discordCategoryId} onChange={setDiscordCategoryId} placeholder="A new category named Tickets" disabled={pending} />
          <p className="text-muted-foreground text-sm">Leave it empty and the bot makes a category for them.</p>
        </div>
      </MoreOptions>
      <PanelPreview panel={{ ...FIRST_PANEL, buttonEmoji: FIRST_PANEL.buttonEmoji ?? "" }} subjects={SERVER_TICKET_CATEGORIES} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" className="h-11 md:h-9" disabled={pending || !staffRoleId || !channelId} aria-describedby="ticket-post-hint" onClick={post}>
          <Send aria-hidden />
          {pending ? "Posting…" : "Post"}
        </Button>
        <p id="ticket-post-hint" className="text-muted-foreground min-w-0 flex-1 basis-48 text-sm" data-record="true">
          {staffRoleId && channelId ? "Switches tickets on and posts the message. You can change every word of it after." : "Pick a role and a channel first."}
        </p>
      </div>
    </Card>
  );
}
