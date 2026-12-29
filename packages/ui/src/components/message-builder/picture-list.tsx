"use client";

import { Fragment, useState } from "react";
import { Ban, Check, ImageOff, ImageUp, Loader2 } from "lucide-react";
import type { MessagePicture, PictureKey } from "@repo/discord-message";
import { cn } from "../../lib/utils";
import type { PictureChoice } from "./types";

/** Where a picture in a message is. Undefined for one the bot has to look up and that isn't there, like the icon of a server without one. */
export const pictureUrl = (picture: MessagePicture | undefined, choices: readonly PictureChoice[] = []): string | undefined =>
  typeof picture === "object" ? picture.url : choices.find(({ key }) => key === picture)?.url;

interface PictureRowProps extends Omit<React.ComponentProps<"button">, "children"> {
  /** For one of a list to pick from. */
  picked?: boolean;
  /** Undefined without a picture to show: then there is an icon. */
  url?: string;
  Icon: React.ComponentType<{ className?: string }>;
  label: string;
  /** What a click does, where that isn't picking it. */
  action?: string;
}

/** One line with a small picture in front of it. */
export const PictureRow = ({ picked, url, Icon, label, action, className, ...props }: PictureRowProps) => (
  <button
    type="button"
    aria-pressed={picked}
    className={cn(
      "flex min-h-11 w-full items-center gap-3 rounded-sm px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 md:min-h-10",
      className,
    )}
    {...props}
  >
    {url ? (
      // eslint-disable-next-line @next/next/no-img-element -- an upload on our CDN or a Discord avatar
      <img src={url} alt="" className="size-7 shrink-0 rounded object-cover" />
    ) : (
      <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded border text-muted-foreground">
        <Icon className="size-4" />
      </span>
    )}
    <span className="min-w-0 flex-1">{label}</span>
    {action && <span className="text-muted-foreground">{action}</span>}
    {picked && <Check aria-hidden className="size-4 shrink-0" />}
  </button>
);

interface PictureListProps {
  choices: readonly PictureChoice[];
  value: MessagePicture | undefined;
  onPick: (picture: PictureKey | undefined) => void;
  /** Finds a picture of their own. Left out where there is no storage for uploads. */
  onOwn?: () => void;
  /** Whether that opens a window with more than uploading. */
  canChoose?: boolean;
  uploading?: boolean;
  /** What went wrong with it. */
  error?: string | null;
}

/** Every picture that can go in one place: the ones the bot looks up when it posts, one of their own, and none. */
export function PictureList({ choices, value, onPick, onOwn, canChoose, uploading, error }: PictureListProps) {
  const [asked, setAsked] = useState<PictureKey | null>(null);
  const own = typeof value === "object" ? value : undefined;
  const pick = (picture: PictureKey | undefined) => {
    setAsked(null);
    onPick(picture);
  };

  return (
    <div>
      {choices.map(({ key, label, url, missing }) => (
        <Fragment key={key}>
          <PictureRow picked={key === value} url={url} Icon={ImageOff} label={label} onClick={() => (missing ? setAsked(key) : pick(key))} />
          {missing && (key === asked || key === value) && (
            <p role="status" className="px-2 pb-2 text-sm text-muted-foreground">
              {missing}
            </p>
          )}
        </Fragment>
      ))}
      {(onOwn || own) && (
        <PictureRow
          picked={Boolean(own)}
          url={uploading ? undefined : own?.url}
          Icon={uploading ? Spinner : ImageUp}
          label={uploading ? "Uploading your picture" : "Your own picture"}
          action={onOwn && !uploading ? (own ? "Change" : canChoose ? "Choose" : "Upload") : undefined}
          disabled={uploading || !onOwn}
          onClick={() => {
            setAsked(null);
            onOwn?.();
          }}
        />
      )}
      <PictureRow picked={value === undefined} Icon={Ban} label="No picture" onClick={() => pick(undefined)} />
      {error && (
        <p role="alert" className="px-2 py-1.5 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export const Spinner = ({ className }: { className?: string }) => <Loader2 className={cn("animate-spin", className)} />;
