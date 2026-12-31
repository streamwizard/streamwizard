"use client";

import { type FormEvent, useState } from "react";
import { Send } from "lucide-react";
import { IconButton, Input } from "@repo/ui";
import { useDemoTracking } from "@/components/public/analytics/use-demo-tracking";
import { DemoChat, type DemoChatLine } from "@/components/public/common/demo-chat";
import { DemoButton, DemoFrame } from "@/components/public/common/demo-frame";
import { reply, say, START_ANSWERS } from "./chat-engine";

/** A chat you can type in, `!cmd add` included: what you add works right away. */

const TRY = ["!uptime", "!followage", "!quote", "!cmd add !rules Be nice"] as const;

const OPENING: DemoChatLine[] = [
  { id: 0, name: "toastcrumb", color: "#a970ff", text: "how long have you been live??" },
  { id: 1, name: "ModMothra", color: "#FF7F50", text: "fourth time tonight. there is a command for that" },
];

export function ChatDemo() {
  const track = useDemoTracking("chat_commands");
  const [draft, setDraft] = useState("");
  const [{ lines, answers }, setChat] = useState(() => ({ lines: say(OPENING, "!uptime", START_ANSWERS.uptime!), answers: START_ANSWERS }));

  const send = (message: string) => {
    const text = message.trim();
    if (!text) return;
    const said = reply(text, answers);
    // What they typed stays on the page: only which kind of thing it was.
    track(text.startsWith("!cmd ") ? "add_command" : said.says === null ? "talk" : "command");
    setChat({ lines: say(lines, text, said.says), answers: said.answers });
    setDraft("");
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send(draft);
  };

  return (
    <DemoFrame label="Demo chat. You're a mod, so everything works.">
      <DemoChat lines={lines} className="h-72" />
      <div className="space-y-3 border-t border-white/[0.08] p-4">
        <div role="group" aria-label="Try one of these" className="flex flex-wrap gap-2">
          {TRY.map((command) => (
            <DemoButton key={command} onClick={() => send(command)} className="font-mono text-xs">
              {command}
            </DemoButton>
          ))}
        </div>
        <form onSubmit={submit} className="flex items-center gap-2">
          <Input value={draft} onChange={({ target }) => setDraft(target.value)} aria-label="Type in the demo chat" placeholder="Type a command, like !commands" maxLength={200} autoComplete="off" enterKeyHint="send" className="h-11 flex-1" />
          <IconButton type="submit" label="Send" className="size-11">
            <Send />
          </IconButton>
        </form>
      </div>
    </DemoFrame>
  );
}
