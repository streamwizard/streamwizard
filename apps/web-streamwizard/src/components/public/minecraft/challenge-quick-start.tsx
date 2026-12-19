import type { ReactNode } from "react";
import Link from "next/link";
import type { ChallengeLoader } from "@repo/cms";
import { FABRIC_API_URL, SERVER_GUIDE_PATH } from "@/lib/minecraft/server-guide";
import { BlockTile } from "./block-tile";
import { InlineCode } from "./inline-code";
import { DOWNLOAD_PANEL_ID } from "./download-panel";
import { PURPLE_INK, TEXT_LINK } from "./styles";

// Three steps from jar to playing, side by side. No server tutorial here:
// that's a guide of its own (SERVER_GUIDE_PATH), linked once it exists. The
// challenge's own notes from the CMS follow as a quiet line.

interface Step {
  title: string;
  body: ReactNode;
}

function steps(loader: ChallengeLoader, minecraftVersion: string, releasesUrl: string): Step[] {
  const download: Step = {
    title: "Download the jar",
    body: (
      <>
        From the{" "}
        <a href={`#${DOWNLOAD_PANEL_ID}`} className={TEXT_LINK}>
          download box
        </a>
        , or{" "}
        <a href={releasesUrl} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>
          GitHub
        </a>
        .
      </>
    ),
  };
  const forVersion = minecraftVersion ? ` for ${minecraftVersion}` : "";
  if (loader === "fabric") {
    return [
      download,
      {
        title: "Drop it in `mods`",
        body: (
          <>
            Next to{" "}
            <a href={FABRIC_API_URL} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}>
              Fabric API
            </a>
            , on Fabric Loader{forVersion}.
          </>
        ),
      },
      { title: "Play", body: "Start the game or server. Playing together? The server needs both jars too." },
    ];
  }
  return [
    download,
    { title: "Drop it in `plugins`", body: `On a Paper or Purpur server${forVersion}. Restart.` },
    { title: "Type `/challenge start`", body: "As an op. Everyone joins with normal Minecraft." },
  ];
}

export function ChallengeQuickStart({
  loader,
  minecraftVersion,
  notes,
  releasesUrl,
}: {
  loader: ChallengeLoader;
  minecraftVersion: string;
  notes: string[];
  releasesUrl: string;
}) {
  return (
    <div>
      <ol className="grid divide-y divide-white/[0.08] overflow-hidden rounded-xl border border-white/[0.1] bg-white/[0.03] md:grid-cols-3 md:divide-x md:divide-y-0">
        {steps(loader, minecraftVersion, releasesUrl).map((step, index) => (
          <li key={step.title} className="p-5">
            <BlockTile className={`size-7 font-mono text-xs ${PURPLE_INK}`}>
              <span aria-hidden>{index + 1}</span>
            </BlockTile>
            <h3 className="mt-3 font-semibold text-foreground">
              <InlineCode text={step.title} />
            </h3>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">{step.body}</p>
          </li>
        ))}
      </ol>

      {(notes.length > 0 || SERVER_GUIDE_PATH) && (
        <div className="mt-5 max-w-2xl space-y-2 text-sm leading-6 text-muted-foreground">
          {notes.map((note, index) => (
            <p key={index} className="whitespace-pre-line">
              {index === 0 && <span className="font-medium text-foreground">Good to know: </span>}
              <InlineCode text={note} />
            </p>
          ))}
          {SERVER_GUIDE_PATH && (
            <p>
              New to servers?{" "}
              <Link href={SERVER_GUIDE_PATH} className={TEXT_LINK}>
                Read the guide
              </Link>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
