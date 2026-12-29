import type { IconType } from "react-icons";
import { FaDiscord, FaTwitch } from "react-icons/fa";

// The colors of the platforms themselves.
const PLATFORMS: Record<"Twitch" | "Discord", { Icon: IconType; color: string }> = {
  Twitch: { Icon: FaTwitch, color: "text-[#9146FF]" },
  Discord: { Icon: FaDiscord, color: "text-[#5865F2]" },
};

/** "Twitch" or "Discord", with its icon. */
export function PlatformLabel({ name }: { name: keyof typeof PLATFORMS }) {
  const { Icon, color } = PLATFORMS[name];
  return (
    <>
      <Icon className={`size-4 shrink-0 ${color}`} aria-hidden />
      {name}
    </>
  );
}
