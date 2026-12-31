"use client";

import { type FormEvent, useId } from "react";
import { DISCORD_LIMITS } from "@repo/discord-message";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label } from "@repo/ui";
import { saveDiscordInvite } from "@/actions/discord/invites";
import { PickerNote } from "@/components/discord/parts/list-picker";
import { RolePicker } from "@/components/discord/parts/role-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { isFull } from "@/components/discord/parts/usage-heading";
import { type SettingsForm, useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { VariableText } from "@/components/discord/parts/variable-text";
import { type LinkSetup, linksFull } from "@/lib/discord/invites/extras";
import { type InviteRow, shortInviteUrl } from "@/lib/discord/invites/overview";
import { type DiscordInviteForm, INVITE_NAME_MAX } from "@/schemas/discord/invites";

interface EditInviteDialogProps {
  guildId: string;
  code: string;
  invite: Pick<InviteRow, "name" | "gone" | "extras">;
  setup: LinkSetup;
  /** Joins are counted. Without that nobody knows who came in with which link. */
  isOn: boolean;
  onClose(): void;
}

/** What the streamer sets for one link: its name, and what whoever joins with it gets. Mount it to open it. */
export function EditInviteDialog({ guildId, code, invite: { name, gone, extras }, setup, isOn, onClose }: EditInviteDialogProps) {
  const id = useId();
  const saved = { name: name ?? "", roleId: extras?.roleId ?? null, welcomeText: extras?.welcomeText ?? "" };
  const form = useSettingsForm<DiscordInviteForm>({
    saved,
    save: (draft) => saveDiscordInvite({ guildId, code, ...draft }),
    done: ({ roleId, welcomeText }) =>
      isOn && (roleId !== saved.roleId || welcomeText !== saved.welcomeText) ? "Saved. It counts for everybody who joins with this link from now on." : "Saved.",
    onSaved: onClose,
  });
  const { draft, change, dirty, pending } = form;

  function submit(event: FormEvent) {
    event.preventDefault();
    form.save();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && form.requestLeave(onClose)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle data-record="true">Set up this link</DialogTitle>
          <DialogDescription>
            {gone
              ? `${shortInviteUrl(code)} doesn't work any more, so you can only change its name.${extras?.roleId ? " Who got a role with it keeps it." : ""}`
              : `For everybody who joins with ${shortInviteUrl(code)}.`}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <SettingsFormFrame
            form={form}
            bar={
              <DialogFooter>
                <Button type="submit" className="h-11 md:h-9" disabled={!dirty || pending}>
                  {pending ? "Saving…" : "Save"}
                </Button>
              </DialogFooter>
            }
          >
            <div className="space-y-2">
              <Label htmlFor={`${id}-name`}>Name</Label>
              <Input
                id={`${id}-name`}
                className="h-11 md:h-9"
                value={draft.name}
                maxLength={INVITE_NAME_MAX}
                placeholder="Instagram bio"
                disabled={pending}
                aria-describedby={`${id}-name-hint`}
                onChange={(event) => change({ name: event.target.value })}
              />
              <p id={`${id}-name-hint`} className="text-muted-foreground text-sm" data-record="true">
                Where you shared it. Only you see this.
              </p>
            </div>
            {!gone && <Extras id={id} form={form} setup={setup} isOn={isOn} isNew={extras === null} />}
          </SettingsFormFrame>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface ExtrasProps extends Pick<EditInviteDialogProps, "setup" | "isOn"> {
  id: string;
  form: SettingsForm<DiscordInviteForm>;
  /** The link has no role and no text yet, so it would be one more for the plan. */
  isNew: boolean;
}

function Extras({ id, form: { draft, change, pending }, setup, isOn, isNew }: ExtrasProps) {
  const noRoom = isNew && isFull(setup.usage);
  const disabled = pending || noRoom;
  return (
    <>
      {noRoom ? (
        <PickerNote>{linksFull(setup.usage.allowed)}</PickerNote>
      ) : (
        !isOn && <PickerNote wrong>Invite tracking is off, so the role and the text do nothing now.</PickerNote>
      )}
      <div className="space-y-2">
        <Label htmlFor={`${id}-role`}>Role</Label>
        <RolePicker id={`${id}-role`} value={draft.roleId} onChange={(roleId) => change({ roleId })} placeholder="No extra role" disabled={disabled} />
        <p className="text-muted-foreground text-sm" data-record="true">
          Anyone with this link gets the role.
        </p>
      </div>
      <VariableText
        id={`${id}-text`}
        label="Welcome text"
        value={draft.welcomeText}
        onChange={(welcomeText) => change({ welcomeText })}
        variables={setup.variables}
        max={DISCORD_LIMITS.embedDescription}
        placeholder={setup.normalText}
        hint="Replaces the text in your join message. Leave it empty for your normal text."
        disabled={disabled}
      />
      {setup.textNote && draft.welcomeText.trim() && <PickerNote wrong>{setup.textNote}</PickerNote>}
    </>
  );
}
