"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { useDemoTracking } from "@/components/public/analytics/use-demo-tracking";
import { BOT } from "@/components/public/common/demo-chat";
import { DemoButton, DemoFrame } from "@/components/public/common/demo-frame";

/*
 * A timer that is due but waits for chat: every press is one message from a
 * viewer, and the fifth one lets the bot speak. The rule is the real one
 * ("Wait for chat"): it counts from the timer's last message.
 */

const NEEDS = 5;

export function TimerDemo() {
  const track = useDemoTracking("chat_timer");
  const [messages, setMessages] = useState(2);
  const isPosted = messages >= NEEDS;

  const press = () => {
    track(isPosted ? "again" : "message");
    setMessages(isPosted ? 0 : messages + 1);
  };

  return (
    <DemoFrame label="Demo. Timer: Discord link, every 15 minutes, wait for 5 messages">
      <div className="p-5 sm:p-6">
        <p className="text-sm text-muted-foreground">15 minutes are up. Messages from viewers since last time:</p>
        <div className="mt-4 flex items-center gap-4">
          <div aria-hidden="true" className="flex flex-1 gap-1.5">
            {Array.from({ length: NEEDS }, (_, index) => (
              <span key={index} className={cn("h-2.5 flex-1 rounded-full transition-colors duration-300", index < messages ? "bg-[#9e7aff]" : "bg-white/[0.1]")} />
            ))}
          </div>
          <p className="text-lg font-semibold tabular-nums">
            {messages} of {NEEDS}
          </p>
        </div>
        <p role="status" className={cn("mt-5 min-h-20 rounded-xl border p-4 text-sm leading-relaxed", isPosted ? "border-purple-400/40 bg-purple-500/10" : "border-dashed border-white/[0.12] text-muted-foreground")}>
          {isPosted ? (
            <>
              <span className="font-semibold" style={{ color: BOT.color }}>
                {BOT.name}
              </span>
              : Want to hang out after stream? Join our Discord.
            </>
          ) : (
            "Chat is quiet, so the bot is too."
          )}
        </p>
        <DemoButton onClick={press} className="mt-4 w-full">
          {isPosted ? "Start over" : "Be a viewer, say something"}
        </DemoButton>
      </div>
    </DemoFrame>
  );
}
