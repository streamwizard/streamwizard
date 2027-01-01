import Link from "next/link";
import { GenZDiscordWorkflowsItem } from "../discord-workflows";

export function GenZSupportTickets() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">support tickets 🎫</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        opened a ticket in our Discord? we save the chat as it happens: the
        messages, everyone&apos;s Discord name + avatar, and images up to 500
        KB. anything bigger (or not an image) we only keep the file name and
        size. edits update, deletes stay but get a &quot;deleted&quot; tag.
        when it closes you get the chat as a file in your DMs, and maybe a
        &quot;rate this ticket&quot; ask. the stars + your comment get saved
        with the ticket. DM the bot and all it does is hand you a button to
        open a ticket, we don&apos;t read or keep the DM. it&apos;s so we can
        actually help if the same bug comes back, and see how we&apos;re
        doing. this one&apos;s about our own server. tickets in a
        streamer&apos;s server are under &quot;Discord servers of
        streamers&quot; below.
      </p>
    </>
  );
}

export function GenZModerationLog() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">our Discord mod log 🛡️</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        our bot keeps a log for the mods of what happens in the server: who
        joins, leaves, gets kicked, banned or timed out, nickname and role
        changes, channel and role changes, and messages that get edited or
        deleted. for edits and deletes that includes the message text, who
        wrote it and where. it saves ur Discord name, ID and avatar, plus ur
        Twitch name if u linked Discord. it goes to staff-only channels and
        our own logs. nobody else sees it.
      </p>
    </>
  );
}

export function GenZServerActivity() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">how active u are in our Discord 💬</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        in the StreamWizard Discord server our bot counts per day how many
        messages u send, how many reactions u give and get, and how long
        u&apos;re in voice. we save that with ur Discord ID, and for voice
        also the channel and when u came and went. plus which number u were
        when u joined. not what u say. everybody there can see these numbers
        with /rank, /leaderboard and /recap, and our team can post the top 3.
        we do it to keep our community active. don&apos;t want it? /privacy
        delete deletes ur numbers and stops the counting. they&apos;re gone
        after 13 months, or when u leave.
      </p>
    </>
  );
}

export function GenZStreamerServers() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">Discord servers of streamers 🤝</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        streamers can use our bot in their own Discord. what we save about u
        there depends on what they switched on:
      </p>
      <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside mb-4">
        <li>
          <span className="font-medium text-foreground">tickets.</span>{" "}
          open one or write in one and we save the chat as it happens: the
          messages, everyone&apos;s Discord name + avatar, what u filled in,
          who opened, took and closed it, ur stars + comment, and images up to
          500 KB, 20 per ticket max. other files: just the name and size.
          edits update, deletes stay with a &quot;deleted&quot; tag. the
          streamer, everyone who can manage the server and whoever got picked
          to answer tickets can get the whole chat as a file, deleted messages
          included, until we delete it. the streamer can limit that to the
          person who took the ticket, the people in it and the server&apos;s
          administrators. opened the ticket? then u can get the file too,
          minus the deleted ones. if the streamer has that on, the bot also
          DMs it to u when the ticket closes. an image we saved opens for
          anyone who has its exact address, and that&apos;s long and random.
        </li>
        <li>
          <span className="font-medium text-foreground">invite links.</span>{" "}
          if the streamer counts who comes in through which invite link, we
          save ur Discord ID, when u joined and through which link. leave the
          server and ur ID is out of there. the streamer sees numbers per
          link, not who came in. made an invite link urself? we save ur
          Discord ID with it and the streamer sees ur name next to that link.
        </li>
        <li>
          <span className="font-medium text-foreground">roles.</span>{" "}
          if our bot gives u a role for being live, for what u are on Twitch,
          for channel points or from a workflow, we save ur Discord ID, ur
          Twitch ID or both, the role, why u got it and until when. picked a
          role with a button, or got one for joining? we only remember for a
          day that the bot changed it.
        </li>
        <li>
          <span className="font-medium text-foreground">voice channels.</span>{" "}
          if the bot makes u a voice channel, we save that it&apos;s urs, if
          it&apos;s locked or hidden, and who u kept out, as long as the
          channel exists. unless the streamer turned that off, we remember the
          name, settings and who u kept out for next time. if their team stops
          u from renaming channels, we save ur Discord ID and name, who did it
          and why.
        </li>
        <GenZDiscordWorkflowsItem />
      </ul>
      <p className="text-muted-foreground leading-relaxed mb-4">
        if the streamer wants to see how busy their server is, we count
        messages, reactions and which emoji, answers, files, time in voice
        channels, and how many people join and leave. those are totals: per
        hour, per day, per channel and per stream. not who wrote, talked or
        joined, and not what was said. private channels only count if the
        streamer picks that, and tickets never do. totals per hour are gone
        after 90 days, the others after 24 months.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        the streamer can also pick counting per member. it&apos;s off until
        they turn it on, and the bot posts a message about it in their server
        first. from then on we save, with ur Discord ID and per day, how many
        messages u send, how many reactions u give and how long u talk in
        voice. not which channel, not what time, not what u said. we do this
        for the streamer: they see a list of their most active members with ur
        Discord name and picture. if they allow it, everybody in that server
        can see that list with /leaderboard. ur own numbers are in /rank.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        don&apos;t want that? use /privacy delete in that server. it deletes
        ur numbers there and stops the counting. we remember ur Discord ID for
        that server so we know not to count u. ur numbers are also gone after
        90 days, when u leave the server, and when the streamer turns the
        counting per member off.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        there&apos;s no mod log of ours in these servers, that&apos;s only in
        our own server. what u do there doesn&apos;t go to our analytics
        either.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        Discord sends our bot the messages in every channel it can see. the bot
        asks to be an administrator, and then that&apos;s every channel in the
        server, private ones too. we only save the ones in tickets. the bot can also read the list of
        members, to see who&apos;s still there. we don&apos;t save that list.
      </p>
    </>
  );
}

export function GenZViewerConnections() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">
        connecting Twitch and Discord as a viewer 🔗
      </h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        in some servers u can connect ur Twitch to ur Discord, to get roles
        for following, subbing, being a VIP or mod, or for channel points. no
        StreamWizard account needed.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        Discord asks u first. then it tells us who u are there and which
        accounts are on ur Discord profile. we only use the Twitch ones, ask
        Twitch for their names, and save nothing about the rest. we save ur
        Discord ID, the ID, login and display name of the Twitch account u
        picked, when u connected them, and which servers with our bot
        u&apos;re in. the access Discord gave us gets used once, ended right
        after and never saved. if Discord doesn&apos;t answer right then, it
        ends by itself within a week.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        it counts in every server with our bot that u&apos;re in, now or
        later. if the streamer of one gives roles for it or uses it in a
        workflow, we ask Twitch if u follow, sub to, mod or are a VIP of their
        channel. those streamers can see which Twitch account is urs, through
        their workflows. everyone else in the server sees the roles u get.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        got a role but haven&apos;t connected ur accounts yet? we save ur
        Twitch ID with that role while it waits for u: 30 days for a role from
        channel points, and 7 to 180 days for one from a workflow, the
        streamer picks.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        changed ur mind? undo it any time on{" "}
        <Link
          href="/discord/link"
          rel="nofollow"
          className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
        >
          the page where u made it
        </Link>
        . then we delete it right away, and the bot takes back the roles u got
        for ur Twitch account, for channel points or from a workflow, in every
        server. what&apos;s already in the history of a streamer&apos;s
        workflows stays there until its own time is up.
      </p>
    </>
  );
}
