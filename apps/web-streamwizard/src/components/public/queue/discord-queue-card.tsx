import { DemoFrame } from "@/components/public/common/demo-frame";
import { DiscordFakeButton, DiscordMessage } from "@/components/public/common/discord-message";

/** The message in Discord that people join from, with the words of the real one. */
export function DiscordQueueCard() {
  return (
    <DemoFrame label="Example of the message in your Discord">
      <div className="bg-[#1e1f22] p-5">
        <DiscordMessage>
          <p className="text-xl font-bold text-white">Play along</p>
          <p>The queue is open. Press Join to get in.</p>
          <p>
            <span className="block font-semibold text-white">Playing now</span>
            LootLars, PixelPia, TurboTess and MossyMax
          </p>
          <p>
            <span className="block font-semibold text-white">Next up</span>
            1. SnackSam <br /> 2. NoScopeNina
          </p>
          <p className="flex gap-2 pt-1">
            <DiscordFakeButton className="bg-[#248046]">Join</DiscordFakeButton>
            <DiscordFakeButton>Leave</DiscordFakeButton>
          </p>
        </DiscordMessage>
      </div>
    </DemoFrame>
  );
}
