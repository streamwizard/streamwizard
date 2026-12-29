import type { ReactNode } from "react";
import { FaTwitch } from "react-icons/fa";

/** The right side of a window that makes something for chat: what it will look like. */
export function ExampleSection({ children }: { children: ReactNode }) {
  return (
    <section className="md:bg-muted/40 md:col-start-2 md:row-span-2 md:row-start-1 md:border-l md:p-6" aria-label="Example">
      <div className="space-y-3 md:sticky md:top-6">
        <h3 className="text-sm font-medium">Looks like this</h3>
        {children}
      </div>
    </section>
  );
}

export function ChatExample({ icon, name, children }: { icon: ReactNode; name: string; children: ReactNode }) {
  return (
    <div className="bg-background rounded-lg border text-sm [overflow-wrap:anywhere]">
      <p className="flex items-center gap-2 border-b px-3 py-2 font-medium">
        {icon}
        {name}
      </p>
      <div className="space-y-2 p-3">{children}</div>
    </div>
  );
}

export function TwitchChatExample({ children }: { children: ReactNode }) {
  return (
    <ChatExample name="Twitch chat" icon={<FaTwitch className="size-4 text-[#9146FF]" aria-hidden />}>
      {children}
    </ChatExample>
  );
}
