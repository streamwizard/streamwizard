import Link from "next/link";
import { DiscordWorkflowsItem } from "../discord-workflows";

export function SupportTickets() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">Discord Support Tickets</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        If you open a support ticket in the StreamWizard Discord server, we
        save the conversation as it happens: the messages, the Discord names
        and avatars of everyone who wrote in it, and images up to 500 KB.
        Other attachments are kept as file name and size only. A message you
        edit is updated; a message you delete is kept and marked as deleted,
        so our team can still follow what the ticket was about. When the
        ticket closes you get a copy of the conversation by Discord DM, unless
        the server has turned that off. That DM may ask you to rate the
        ticket; the rating and any comment you add are stored with the
        ticket. If you send the bot a direct message, it only answers with a
        button to open a ticket; the text of that message is not read or
        stored. Our team uses this history to follow up on your issue and to
        see how support is doing. If your Discord account is linked to
        StreamWizard, our servers also note in PostHog that you opened,
        closed or rated a ticket: the ticket number, category, product, how
        it closed and your rating, never the subject, the messages or your
        comment. Those notes are tied to your account ID like the account
        events described under analytics below. All of this is about our own
        server. For tickets in a streamer&apos;s server, see &quot;Discord
        Servers of Streamers&quot; below.
      </p>
    </>
  );
}

export function ModerationLog() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">Discord Server Moderation Log</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        To keep the StreamWizard Discord server safe, our bot keeps a log for
        our moderators of what happens in the server: members joining,
        leaving, being kicked, banned or timed out, nickname and role
        changes, changes to roles and channels, and edited or deleted
        messages. For edited and deleted messages the log includes the
        author, the channel and the text of the message. It also records
        your Discord name, Discord user ID and avatar, and, if you linked
        Discord to StreamWizard, your Twitch username. The log is posted to
        staff-only channels in the server and stored with our other
        platform logs.
      </p>
    </>
  );
}

export function ServerActivity() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">Your Activity in Our Discord Server</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        In the StreamWizard Discord server, our bot counts per day how many
        messages you send, how many reactions you give and get, and how long
        you are in voice channels. We save that with your Discord ID, and for
        voice also the channel and when you came and went. We also save which
        number you were when you joined. We don&apos;t save what you say.
        Everybody in the server can see these numbers with /rank, /leaderboard
        and /recap, and our team can post the top 3. We do this to keep our
        community active. Use /privacy delete to delete your numbers and stop
        the counting. We delete them after 13 months, or when you leave.
      </p>
    </>
  );
}

export function StreamerServers() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">Discord Servers of Streamers</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        Streamers can use our bot in their own Discord server. What we save
        about you there depends on what the streamer switched on:
      </p>
      <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside mb-4">
        <li>
          <span className="font-medium text-foreground">Tickets.</span>{" "}
          If you open a ticket or write in one, we save the conversation as it
          happens: the messages, the Discord names and avatars of everyone who
          wrote in it, what you filled in, who opened, took and closed it,
          your rating and comment, and images up to 500 KB, 20 per ticket at
          most. Of other files we keep the name and the size. A message you
          edit is updated. A message you delete is kept and marked as deleted.
          The streamer, everyone who may manage the server and the people
          chosen to answer tickets can get the whole conversation as a file,
          with the deleted messages, until we delete it. The streamer can
          limit that to the person who took the ticket, the people in it and
          the administrators of the server. If you opened the ticket, you can
          get the file too, without the deleted messages. If the streamer has
          that on, the bot also sends it to you by Discord DM when the ticket
          closes. An image we saved can be opened by anyone who has its exact
          address, which is long and random.
        </li>
        <li>
          <span className="font-medium text-foreground">Invite links.</span>{" "}
          If the streamer counts who comes in through which invite link, we
          save your Discord ID, when you joined and through which link. When
          you leave the server, we delete your Discord ID from it. The
          streamer sees numbers per link, not who came in. If you made an
          invite link yourself, we save your Discord ID with it, and the
          streamer sees your name next to that link.
        </li>
        <li>
          <span className="font-medium text-foreground">Roles.</span>{" "}
          If our bot gives you a role for being live, for what you are on
          Twitch, for channel points or from a workflow, we save your Discord
          ID, your Twitch ID or both, the role, why you got it and until when.
          If you pick a role with a button or get one when you join, we only
          remember for a day that the bot changed it.
        </li>
        <li>
          <span className="font-medium text-foreground">Voice channels.</span>{" "}
          If the bot makes a voice channel for you, we save that it is yours,
          if it is locked or hidden, and who you kept out, for as long as the
          channel is there. Unless the streamer turned that off, we remember
          the name, the settings and who you kept out for the next time. If
          the streamer&apos;s team stops you from renaming channels, we save
          your Discord ID and name, who did it and the reason.
        </li>
        <DiscordWorkflowsItem />
      </ul>
      <p className="text-muted-foreground leading-relaxed mb-4">
        If the streamer wants to see how busy their server is, we count
        messages, reactions and which emoji they are, answers, files, time in
        voice channels, and how many people join and leave. We save totals: per
        hour, per day, per channel and per stream. In those we don&apos;t save
        who wrote, talked or joined, or what was said. Private channels only count if the streamer chooses that, and tickets
        never do. Totals per hour go after 90 days, the others after 24
        months.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        The streamer can also choose to count per member. That is off until
        they turn it on, and the bot then first posts a message about it in
        their server. From then on we save, with your Discord ID and per day,
        how many messages you send, how many reactions you give and how long
        you talk in voice channels. We don&apos;t save in which channel, at
        what time or what you said. We do this for the streamer, who sees a
        list of their most active members with your Discord name and picture.
        If they allow it, everybody in that server can see that list with
        /leaderboard. You see your own numbers with /rank.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        Don&apos;t want to be counted? Use /privacy delete in that server. It
        deletes your numbers there and stops the counting. We remember your
        Discord ID for that server, so we know not to count you. Your numbers
        also go after 90 days, when you leave the server, and when the
        streamer turns the counting per member off.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        We don&apos;t keep a moderation log in these servers. That only
        happens in our own server. We don&apos;t send what you do there to our
        analytics.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        Discord sends our bot the messages in every channel it can see. The bot
        asks to be an administrator, and then that is every channel in the
        server, also the private ones. We only save the ones in tickets. The bot can also read the list of
        members, to see who is still there. We don&apos;t save that list.
      </p>
    </>
  );
}

export function ViewerConnections() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">
        Connecting Twitch and Discord as a Viewer
      </h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        In some servers you can connect your Twitch account to your Discord
        account, to get roles for following, subscribing, being a VIP or a
        moderator, or for channel points. You don&apos;t need a StreamWizard
        account for that.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        Discord asks you first. It then tells us who you are there and which
        accounts you connected to your Discord profile. We only use the Twitch
        accounts in that list, ask Twitch for their names, and save nothing
        about the others. We save your Discord ID, the ID, login and display
        name of the Twitch account you chose, when you connected them, and
        which servers with our bot you are in. We use the access Discord gave
        us once, end it right after and never save it. If Discord doesn&apos;t
        answer at that moment, the access ends by itself within a week.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        The connection counts in every server with our bot that you are in,
        now or later. If the streamer of such a server gives roles for it or
        uses it in a workflow, we ask Twitch if you follow, subscribe to,
        moderate or are a VIP of their channel. Those streamers can see which
        Twitch account is yours, through their workflows. Other people in the
        server can see the roles you get.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        If you get a role and haven&apos;t connected your accounts yet, we
        save your Twitch ID with that role while it waits for you: 30 days for
        a role from channel points, and 7 to 180 days for one from a workflow,
        which the streamer picks.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        You can undo the connection at any time on{" "}
        <Link
          href="/discord/link"
          rel="nofollow"
          className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
        >
          the page where you made it
        </Link>
        . Then we delete it right away, and the bot takes back the roles you
        got for your Twitch account, for channel points or from a workflow, in
        every server. What is already in the history of a streamer&apos;s
        workflows stays there until its own period ends.
      </p>
    </>
  );
}
