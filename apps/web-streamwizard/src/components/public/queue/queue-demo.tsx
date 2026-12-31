"use client";

import { useState } from "react";
import { QueueList, buildQueueView, createDefaultQueueWidgetConfig } from "@repo/ui/overlay";
import { useDemoTracking } from "@/components/public/analytics/use-demo-tracking";
import { DemoChat, YOU } from "@/components/public/common/demo-chat";
import { DemoButton, DemoFrame } from "@/components/public/common/demo-frame";
import { FootageCredit } from "@/components/public/common/footage-credit";
import { SceneClip } from "@/components/public/home/obs/scene-clip";
import { type DemoQueue, GROUP, join, next, nextViewer, setOpen, startQueue } from "./queue-engine";

/** Run a queue: join it, let others join, take the next four. The box on the stream is the real overlay widget. */

const WIDGET = { ...createDefaultQueueWidgetConfig(), fontSize: 15 };

export function QueueDemo({ cdnUrl }: { cdnUrl: string }) {
  const track = useDemoTracking("viewer_queue");
  const [queue, setQueue] = useState(startQueue);
  const { isOpen, playing, waiting, lines } = queue;
  const viewer = nextViewer(queue);
  const view = buildQueueView({ open: isOpen, playing: [...playing], next: [...waiting], waiting: waiting.length, join: "!join" }, WIDGET);

  const change = (action: string, to: (now: DemoQueue) => DemoQueue) => {
    track(action);
    setQueue(to);
  };

  return (
    <>
      <DemoFrame label="Demo. You're the streamer, and also in your own chat.">
        <div className="grid md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="relative min-h-80 overflow-hidden bg-[linear-gradient(160deg,#1b2440_0%,#2a1c3d_55%,#12161f_100%)] md:min-h-[26rem]">
            <SceneClip scene="IRL" active cdnUrl={cdnUrl} />
            <p className="absolute top-3 right-3 rounded bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">LIVE</p>
            <div className="absolute inset-y-3 left-3 w-52 sm:w-60">{view && <QueueList view={view} cfg={WIDGET} />}</div>
          </div>
          <DemoChat lines={lines} className="h-64 border-t border-white/[0.08] md:h-[26rem] md:border-t-0 md:border-l" />
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.08] p-4">
          <DemoButton disabled={waiting.length === 0} onClick={() => change("next", next)} className="border-purple-400/50 bg-purple-500/20 hover:bg-purple-500/30">
            Next {GROUP}
          </DemoButton>
          <DemoButton onClick={() => change("join", (now) => join(now, YOU.name))}>Type !join yourself</DemoButton>
          <DemoButton disabled={!viewer} onClick={() => viewer && change("viewer", (now) => join(now, viewer))}>
            Let a viewer join
          </DemoButton>
          <DemoButton onClick={() => change(isOpen ? "close" : "open", (now) => setOpen(now, !isOpen))}>{isOpen ? "Close" : "Open"} the queue</DemoButton>
        </div>
      </DemoFrame>
      <FootageCredit section="queue_demo" />
    </>
  );
}
