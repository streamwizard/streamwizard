import Link from "next/link";
import { Eye, Save, Undo2, Users } from "lucide-react";

const FACTS = [
  {
    icon: Eye,
    title: "What we read",
    text: "Who you are on Discord, and the accounts on your Discord profile. We only use the Twitch ones.",
  },
  {
    icon: Save,
    title: "What we save",
    text: "Your Discord ID, the ID and name of your Twitch account, which servers with our bot you're in, and the roles you got there.",
  },
  {
    icon: Users,
    title: "Who sees it",
    text: "Every server you're in that uses our bot can see which Twitch account is yours. To give out roles, we ask Twitch if you follow or sub to the streamer of that server, and if you're a VIP or mod there.",
  },
  {
    icon: Undo2,
    title: "How to undo it",
    text: "Disconnect on this page, any time. The roles you got through it come off again.",
  },
];

/** What connecting does with somebody's data. On every page that leads to it, so nobody finds out afterwards. */
export function ViewerFacts() {
  return (
    <section aria-label="What happens with your data" className="space-y-4 text-sm">
      <ul className="space-y-4">
        {FACTS.map(({ icon: Icon, title, text }) => (
          <li key={title} className="flex gap-3">
            <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div>
              <h2 className="font-medium">{title}</h2>
              <p className="leading-relaxed text-muted-foreground">{text}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">
        The long version is in our{" "}
        <Link href="/privacy-policy" className="text-foreground underline underline-offset-4">
          privacy policy
        </Link>
        .
      </p>
    </section>
  );
}
