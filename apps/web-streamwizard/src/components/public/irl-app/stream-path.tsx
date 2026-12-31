import { Cloud, type LucideIcon, Server, Smartphone, Tv } from "lucide-react";

/** The way from the phone to Twitch, and which part survives a tunnel. */

const STOPS: readonly { icon: LucideIcon; title: string; text: string }[] = [
  { icon: Smartphone, title: "Your phone", text: "Films, and sends over Wi-Fi and mobile data at the same time." },
  { icon: Server, title: "Our server", text: "Puts both back together. It keeps your session when you lose signal." },
  { icon: Cloud, title: "Your Cloud OBS", text: "Your scenes and overlays. It switches to a fallback scene by itself." },
  { icon: Tv, title: "Twitch", text: "Gets its stream from Cloud OBS, so a tunnel doesn't end it." },
];

export function StreamPath() {
  return (
    <ol className="mx-auto grid max-w-5xl gap-8 sm:grid-cols-2 lg:grid-cols-4">
      {STOPS.map(({ icon: Icon, title, text }, index) => (
        <li key={title} className="border-t border-white/[0.12] pt-5">
          <Icon className="size-6 text-purple-300" aria-hidden="true" />
          <h3 className="mt-4 text-lg font-semibold">
            {index + 1}. {title}
          </h3>
          <p className="mt-2 leading-relaxed text-muted-foreground">{text}</p>
        </li>
      ))}
    </ol>
  );
}
