import { LegalNotice } from "@/components/legal/legal-notice";
import { LegalTabs } from "@/components/legal/legal-tabs";
import { LEGAL_CONTACT_EMAIL } from "@/lib/public/legal";
import Link from "next/link";

const LAST_UPDATED = "29 December 2026";
const CONTACT_EMAIL = LEGAL_CONTACT_EMAIL;

function NormalContent() {
  return (
    <>
      <h1 className="text-4xl font-bold mb-2">Privacy Policy</h1>
      <p className="text-sm text-muted-foreground mb-12">
        Last updated: {LAST_UPDATED}
      </p>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">1. Who We Are</h2>
        <p className="text-muted-foreground leading-relaxed">
          StreamWizard is a Twitch stream management tool that helps streamers
          organise clips, manage overlays, and interact with their audience. The
          service is operated by J. van der Wit and can be contacted at{" "}
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            {CONTACT_EMAIL}
          </a>
          . Our servers are hosted at Hetzner Online GmbH, Industriestr. 25,
          91710 Gunzenhausen, Germany.
        </p>
        <p className="text-muted-foreground leading-relaxed mt-4">
          Streamers can add our bot to their own Discord server. In that server
          the streamer decides what the bot does, such as which roles you get,
          what tickets are about and who answers them. We do that work for them.
          Connecting your Twitch account to your Discord account works the same
          everywhere, so we are responsible for that part. You can come to us
          with a question or a request in both cases.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          2. What Data We Collect
        </h2>

        <h3 className="text-lg font-medium mb-2">
          Account &amp; Authentication Data
        </h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          When you sign in via Twitch OAuth we receive and store your Twitch
          user ID, display name, email address, profile picture URL, and OAuth
          access and refresh tokens (stored encrypted). We request only the
          Twitch scopes required to deliver the service.
        </p>

        <h3 className="text-lg font-medium mb-2">App Content</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          We store the content you create inside StreamWizard: clip folders,
          overlay configurations, widget settings, workflows, how you set up our
          bot in your Discord servers, and related metadata. Of each of those
          servers we save its ID, name and icon, which Discord account added the
          bot, and what the bot posted there. If you want alerts for other
          Twitch channels, we save the Twitch ID, public name and picture of
          those channels. Our team can see which servers use our bot, who added
          it and what isn&apos;t working there.
        </p>

        <h3 className="text-lg font-medium mb-2">Clips On Our Public Pages</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          Our home, clips and overlays pages show popular clips of streamers
          who use StreamWizard. If one of yours is among them, visitors see
          the clip with its title, view count, your channel name and the name
          of whoever made the clip. To keep yours off these pages, turn off
          &quot;Show my clips on streamwizard.org&quot; in Settings →
          Preferences.
        </p>

        <h3 className="text-lg font-medium mb-2">Workflows You Share</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          If you share a workflow in the public library, everyone can see its
          name, your description, and its steps with their settings and texts.
          Your Twitch name only shows if you switch that on. Our team reviews
          each workflow first and can see who sent it. You can take it out of
          the library at any time, and it also goes when you delete the
          workflow or your account. Copies other streamers already made are
          theirs and stay.
        </p>

        <h3 className="text-lg font-medium mb-2">Workflow Run History</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          When something in a streamer&apos;s channel or Discord server starts
          one of their workflows, we store that run so the streamer can see what
          happened: the event that started it, and the result of each step. If a
          viewer or a member of the server caused the event, this includes their
          Twitch or Discord username and user ID, and what they wrote with it,
          such as a chat message, a Discord command, or the text with a cheer, a
          subscription or a channel point reward. If a step looks up a viewer,
          it includes what it found, such as how long they have followed, or
          which Discord account belongs to their Twitch account. The streamer
          sees this in their own dashboard, and our team can see it when we help
          them.
        </p>

        <h3 className="text-lg font-medium mb-2">Comments</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          If you comment on a post, we store your text, the time and your
          account. Once it is approved, everyone can read it with your Twitch
          name. We also store which comments you reported, how often you
          posted recently, whether your comments need approval first, and
          whether you were blocked from commenting.
        </p>

        <h3 className="text-lg font-medium mb-2">IRL GPS Location</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          If you open a GPS overlay on your phone and allow location access,
          your phone&apos;s browser sends its position to our servers:
          latitude, longitude, altitude, speed, heading, GPS accuracy and the
          time of each reading. Nothing is read unless a GPS overlay is open
          and you have allowed it. We pass each reading straight on to your own
          overlays so the IRL widgets can show it. We only store readings while
          you are live on Twitch: each one is saved with your account ID and
          the stream it belongs to, up to about one per second while you move
          and one every 10 seconds while you stand still. Readings from before
          you go live or after your stream ends reach your overlays but are
          never saved. We use the stored track to fix and improve the GPS
          widgets, such as the distance counter. Your stored readings are
          included when you download your data.
        </p>
        <p className="text-muted-foreground leading-relaxed mb-4">
          The Walking stats overlay template can show your town and the
          weather. To do that, the browser running your overlay sends your
          coordinates (rounded to a few metres) directly to{" "}
          <Link
            href="https://osmfoundation.org/wiki/Privacy_Policy"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            OpenStreetMap Nominatim ↗
          </Link>{" "}
          for the place name and to{" "}
          <Link
            href="https://open-meteo.com/en/terms"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Open-Meteo ↗
          </Link>{" "}
          for the weather. These are independent services, not our
          processors: they also see that browser&apos;s IP address, and their
          own privacy policies apply. Turn off the location or weather field in
          the widget&apos;s settings and those requests stop. Custom widgets
          you add to an overlay can make the same requests.
        </p>

        <h3 className="text-lg font-medium mb-2">IRL Streams</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          If you send an IRL stream to our servers, we store when it started
          and ended, the protocol, the IP address it came from, and
          measurements of the connection such as bitrate and packet loss. We
          use this to keep streams stable and to help you when one drops.
        </p>

        <h3 className="text-lg font-medium mb-2">
          Diagnostics From the Phone App
        </h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          If something goes wrong in the StreamWizard Live app, you can send us
          diagnostics from your phone. Nothing is sent until you tap Send, and
          you choose which parts go along: the app version, phone model and
          Android version, what the app logged, crash reports and why the app
          stopped, your app settings, the state of the phone (such as battery,
          heat and free storage), your mobile carriers and whether Wi-Fi or a
          VPN was on, and a note you write. Location is left out unless you
          add it to that one report: then we also get mobile cell ids and
          sometimes the GPS route of a test stream, which show where you were.
          Our team reads this next to what our servers stored about your
          streams at that time, to find out what went wrong. We keep a log of
          who on our team opened it.
        </p>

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
          <li>
            <span className="font-medium text-foreground">Workflows.</span>{" "}
            If the streamer made a workflow for it, we save it when you use a
            command, press a button, join the server, get or lose a role, or
            connect your Twitch account. That includes your Discord name and ID,
            and what you typed with a command. See &quot;Workflow Run
            History&quot; above.
          </li>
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
          When they turn that on, our bot also reads the messages of the 30 days
          before once, in the same channels, and adds them to those totals. We
          don&apos;t save the messages or who wrote them.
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
          <span className="text-foreground font-medium">Birthdays.</span> If the
          streamer has birthdays on, you can tell the bot your birthday. Only
          you can fill it in. We save your Discord ID, the day and the month. We
          don&apos;t ask for the year, so we don&apos;t know your age. On the
          day, the bot can post a message with your name in that server, and
          give you a role for the day. Everybody in the server can see that. If
          the streamer allows it, everybody there can also ask the bot for the
          next birthdays. We delete your birthday when you remove it or leave
          the server.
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

        <h3 className="text-lg font-medium mb-2">Analytics Data</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          We use PostHog (EU region) to collect page-view events and click
          interactions. Your IP address is discarded at ingestion and is never
          stored with analytics events. If you accept analytics and sign in,
          your PostHog analytics profile is linked to your StreamWizard
          account ID, with your Twitch ID and display name, so we can
          understand how the product is used. If you decline, we count page
          views, clicks and what happens on a page (such as how far someone
          reads or which demo they try) in cookieless mode instead: no
          cookies, no identifiers, no profile. Only anonymous, aggregated statistics
          that cannot be tied to you. Separately, our servers record what you
          do with your account (for example signing in, opening the dashboard
          (once a day, for which we keep the date of your last visit),
          finishing onboarding,
          creating or saving an overlay, making, changing, testing or sharing
          a workflow, uploading a file, syncing clips, starting Cloud
          OBS, your plan starting, changing or ending, something in the
          dashboard giving an error, or one of your overlays loading in OBS),
          tied to your account
          ID under legitimate interest, whether or not you
          accepted analytics. For an error they say which part of the
          dashboard it was in and what kind of error it was, never what you
          typed. When a sign-in fails, we count that with the reason, and
          without an account if we don&apos;t know whose it was. For a workflow they say what starts it and which
          kinds of steps it has, never its name, your texts or settings, or
          anything about your viewers. While your workflows are switched on, we
          also count how often they run, which kinds of steps run, and how
          often that works, fails or is skipped. Those server-side events carry your
          browser&apos;s user-agent string (so PostHog can tell them apart from
          automated traffic) but never your IP address or location. A few of
          them are milestones for your account: signing up or signing in,
          creating an overlay, one of your overlays loading in OBS for the
          first time, syncing clips, creating a clip folder, and linking
          Discord. Those keep a profile for your account in PostHog, whatever
          you answered on the cookie banner. It holds your account ID, your
          email address, your Twitch display name (so an email can greet you
          by name), when you first finished each of those setup steps (so a
          setup email only mentions what you haven't done yet) and your
          answer on marketing email (see Emails We Send below), and unless
          you accepted analytics nothing else about you, so we
          can see where new streamers get stuck in setup and reach the
          accounts it concerns. It is never linked to the cookieless browsing
          of a visitor who declined analytics: your browsing only joins it if
          you accept analytics. When you delete your account, your email and
          display name are removed from it right away. When you create an account, that sign-up event
          also notes how you found us: the domain of the site that linked you
          here (for example google.com, never the full address), any campaign
          tags in the link (utm_source and the like), the first page you
          opened, and which sign-in button you pressed. Your browser keeps
          this in memory only, not in a cookie or storage, and sends it when
          you press a Twitch sign-in button. You can object to them at any
          time (see Your Rights below). On the same basis, we copy a few facts about your
          account from our database into PostHog, so we can read them next to
          those events: when the account was made, your plan, whether you
          finished onboarding, whether you are a Twitch affiliate or partner,
          and the size and settings of what you made (overlays, clips, Cloud
          OBS, media files). For your workflows: how many you have next to what
          your plan allows, whether they are on, and which kinds of steps they
          have and in what order. Never your email, name, Twitch login, file
          names or anything you typed. An objection covers this copy too. If your browser sends the Global Privacy Control signal,
          we treat that as declining analytics and do not show the cookie
          banner. If you accept analytics, PostHog also records session
          replays: how the page looked and where you clicked, so we can see
          where people get stuck. Everything you type, and all text about you
          or your content (such as your Twitch name, clip and overlay titles,
          and chat), is masked in your browser before anything is sent. Only
          text we wrote ourselves, such as step titles and button labels,
          stays readable. Images and video are left out. If you decline, or
          have not answered yet, nothing is recorded. When an automated crawler (a search engine or an AI
          assistant) reads one of our public pages, we record which page and
          the crawler&apos;s user-agent string, never an IP address. PostHog
          stores data on EU infrastructure.
        </p>
        <p className="text-muted-foreground leading-relaxed mb-4">
          Now and then the dashboard asks you a short question, for example
          what kept you from getting an overlay on stream. Answering is up to
          you. If you answer, we store your answer with your account, and
          PostHog counts which option you picked like the account events
          above, on the same basis and whatever you answered on the cookie
          banner. An objection stops that too. Anything you type in the
          optional text box stays in our own database: it never goes to
          PostHog, and it is deleted after 1 year, or with your account if
          you delete that sooner.
        </p>

        <h3 className="text-lg font-medium mb-2">Emails We Send</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          We send two kinds of email, both through PostHog (EU region) to the
          email address on your Twitch account. Service emails are about your
          own account, for example a reminder when you started setting up an
          overlay but it never went live. We send these under legitimate
          interest, never with offers in them, and each has an unsubscribe
          link. Marketing emails (new features, tips and offers) only go out
          if you said yes, on the question in your dashboard or in Settings.
          We save your answer with the time, where you gave it and the wording
          you saw, so we can show what you agreed to. You can withdraw at any
          time in Settings or with the unsubscribe link in any email; that
          stops marketing email right away. An unsubscribe in an email is
          saved as your answer in Settings too. Service emails and marketing
          emails have separate unsubscribe lists, so leaving one keeps the
          other as it is. We don&apos;t track whether you open our emails or
          click their links. We don&apos;t send marketing
          messages by Discord DM.
        </p>

        <h3 className="text-lg font-medium mb-2">
          Error &amp; Performance Data
        </h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          We use Sentry to capture application errors. Error reports may contain
          your account ID, browser type, operating system, and the URL where the
          error occurred. No passwords or payment data are included in error
          reports. Errors in our Discord bot, and in what our site and servers
          do for it, can also hold the ID of a server, channel, message or
          ticket and your Discord user ID, but not the text of your messages. If
          you accept analytics, Sentry may also record a session replay of a
          visit where an error occurs, so we can see what led up to a bug.
          Replays mask all text and block images and video. If you decline, no
          replay is recorded.
        </p>

        <h3 className="text-lg font-medium mb-2">Server Logs</h3>
        <p className="text-muted-foreground leading-relaxed">
          Our servers automatically log IP addresses, request timestamps, HTTP
          methods, and response status codes. These logs are used for security
          monitoring and are not shared with third parties.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          3. Why We Process Your Data
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-muted-foreground border-collapse">
            <thead>
              <tr className="border-b border-border">
                <th className="text-left py-2 pr-4 font-medium text-foreground">
                  Purpose
                </th>
                <th className="text-left py-2 pr-4 font-medium text-foreground">
                  Legal basis (GDPR Art. 6)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              <tr>
                <td className="py-2 pr-4">
                  Providing the service (auth, app features)
                </td>
                <td className="py-2">
                  Performance of a contract (Art. 6(1)(b))
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Showing your live GPS position on your overlays
                </td>
                <td className="py-2">
                  Performance of a contract (Art. 6(1)(b))
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Showing popular clips on our public pages (you can turn this
                  off)
                </td>
                <td className="py-2">Legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">Showing the comments you post</td>
                <td className="py-2">
                  Performance of a contract (Art. 6(1)(b))
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Showing streamers what their workflows did (run history),
                  including the viewers who started them
                </td>
                <td className="py-2">Legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Storing your GPS track while you are live, to fix and improve
                  the GPS widgets
                </td>
                <td className="py-2">Legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Product analytics &amp; improvement
                </td>
                <td className="py-2">Legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Error tracking &amp; service stability
                </td>
                <td className="py-2">Legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">Security &amp; fraud prevention</td>
                <td className="py-2">Legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Reviewing comments, handling reports, and limiting or
                  blocking people who misuse them
                </td>
                <td className="py-2">Legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">Service emails about your account</td>
                <td className="py-2">Legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">Marketing emails</td>
                <td className="py-2">Consent (Art. 6(1)(a))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Support ticket history (Discord)
                </td>
                <td className="py-2">Legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Discord server moderation log
                </td>
                <td className="py-2">Legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Counting how active members are in our own Discord server
                </td>
                <td className="py-2">Legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Running our bot in a Discord server, for the streamer who
                  added it
                </td>
                <td className="py-2">
                  Performance of a contract (Art. 6(1)(b))
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Running our bot for the members of that server: tickets,
                  roles, invite links, voice channels, workflows, birthdays and
                  activity numbers
                </td>
                <td className="py-2">Legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  Connecting your Twitch and Discord account as a viewer, and
                  asking Twitch what you are in a streamer&apos;s channel
                </td>
                <td className="py-2">Consent (Art. 6(1)(a))</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          4. Third-Party Processors
        </h2>
        <p className="text-muted-foreground leading-relaxed mb-4">
          We share data with the companies below. The ones that process it for
          us do so under a GDPR-compliant data processing agreement. Twitch and
          Discord handle it under their own privacy policies.
        </p>
        <ul className="space-y-4 text-muted-foreground">
          <li>
            <span className="font-medium text-foreground">Supabase</span> —
            authentication, database and the diagnostics files you send. Data is
            stored in the EU region.{" "}
            <Link
              href="https://supabase.com/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              Privacy policy ↗
            </Link>
          </li>
          <li>
            <span className="font-medium text-foreground">PostHog Inc.</span> —
            product analytics and sending our emails. We use PostHog&apos;s EU region
            (eu.i.posthog.com). PostHog may process data outside the EEA
            including in the US; this is covered by a signed Data Processing
            Agreement, Standard Contractual Clauses (EU Commission Decision
            2021/914), and PostHog&apos;s participation in the EU-US Data Privacy
            Framework.{" "}
            <Link
              href="https://posthog.com/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              Privacy policy ↗
            </Link>
          </li>
          <li>
            <span className="font-medium text-foreground">Sentry</span> — error
            and performance monitoring.{" "}
            <Link
              href="https://sentry.io/privacy/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              Privacy policy ↗
            </Link>
          </li>
          <li>
            <span className="font-medium text-foreground">
              Hetzner Online GmbH
            </span>{" "}
            — server hosting in Germany.{" "}
            <Link
              href="https://www.hetzner.com/legal/privacy-policy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              Privacy policy ↗
            </Link>
          </li>
          <li>
            <span className="font-medium text-foreground">
              Cloudflare, Inc.
            </span>{" "}
            — network and file storage. Traffic to StreamWizard passes through
            Cloudflare, so it sees your IP address. The files you upload
            and images from tickets, in our Discord server and in those of
            streamers, are stored there.{" "}
            <Link
              href="https://www.cloudflare.com/privacypolicy/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              Privacy policy ↗
            </Link>
          </li>
          <li>
            <span className="font-medium text-foreground">
              Twitch Interactive, Inc.
            </span>{" "}
            — OAuth authentication provider. Your use of Twitch is governed by
            Twitch&apos;s own privacy policy. If you connected Discord as a
            viewer, we ask Twitch if you follow, subscribe to, moderate or
            are a VIP of a channel.{" "}
            <Link
              href="https://www.twitch.tv/p/en/legal/privacy-notice/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              Privacy policy ↗
            </Link>
          </li>
          <li>
            <span className="font-medium text-foreground">Discord Inc.</span> —
            our Discord server, and our bot there and in the servers of
            streamers who added it. If you link Discord, Discord tells us who
            you are there. What our bot posts goes through Discord and is stored
            by it: go-live posts, clips and recaps with the name of who made a
            clip, planned streams, welcome messages, tickets, log entries,
            direct messages, and what your own workflows post to
            Discord.{" "}
            <Link
              href="https://discord.com/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              Privacy policy ↗
            </Link>
          </li>
        </ul>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">5. Data Retention</h2>
        <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside">
          <li>
            Account and app data: retained while your account is active. Upon
            account closure, your account and app data are explicitly purged
            from active systems and backups within 3 months.
          </li>
          <li>
            Inactive accounts: if you don&apos;t sign in or stream with
            StreamWizard for 24 months, we delete your account and its data the
            same way as when you delete it yourself. We email you 30 days
            before; signing in once keeps your account. Accounts with an active
            plan, and accounts without an email address we can warn, are not
            deleted this way.
          </li>
          <li>
            Disconnected from Twitch: if you disconnect StreamWizard on Twitch,
            we email you and delete your account and its data 7 days later, the
            same way as when you delete it yourself. Signing in again before
            then keeps your account.
          </li>
          <li>
            Analytics data (PostHog): data linked to your account is deleted 12
            months after your last activity. The account facts we copy from our
            database leave PostHog at the next daily sync after you delete
            your account. Your email address and display name on your PostHog
            profile are removed as soon as you delete your account. Your answer on
            marketing email is kept while your account exists and deleted with
            it. Anonymous, aggregated statistics that cannot be tied
            to you may be kept for up to 7 years.
          </li>
          <li>Session replays (PostHog): deleted after 30 days.</li>
          <li>
            Answers to questions in the dashboard: the option you picked is
            kept with your account and deleted with it. Anything you typed is
            deleted after 1 year.
          </li>
          <li>Feedback you send us from the dashboard: deleted after 1 year.</li>
          <li>
            Comments: kept until you delete them, we remove them, or you
            delete your account. Your reports, limits and any block are
            deleted with your account.
          </li>
          <li>
            Events on your channel, such as follows, subs, bits, raids and
            channel point redemptions, including the name of the viewer:
            deleted after 180 days. Text a viewer typed with one is deleted
            after 30 days.
          </li>
          <li>
            IRL streams: the IP address is deleted 30 days after the stream
            ended and the connection measurements 30 days after they were
            taken. The record of the stream itself is deleted after 90 days.
          </li>
          <li>
            Public Twitch details we look up for your overlays, such as the
            name and profile picture of someone in your chat, badges and
            emotes: we use a copy for 7 days at most and delete it 1 day after
            that.
          </li>
          <li>
            Workflow run history: kept for the number of days that comes with
            the streamer&apos;s plan (7 days on the free plan), then deleted.
            It also goes when the streamer deletes the workflow or their
            account.
          </li>
          <li>
            IRL GPS readings: deleted 30 days after they are saved, or right
            away if you delete your account.
          </li>
          <li>
            Diagnostics you send from the phone app: deleted 30 days after you
            send them, or right away if you delete your account.
          </li>
          <li>
            Discord support tickets: conversations, images and your feedback
            comment are deleted 12 months after the ticket closes; the rating
            itself stays as a number, and so do the dates and the Discord name
            and ID of who took and who closed the ticket. If you closed it
            yourself, that is you. If you delete your account while your Discord
            account is linked, your messages in tickets are anonymised, your
            feedback comment and images removed. Replies from our team stay. All
            of this also goes for tickets in a streamer&apos;s server and for
            the Discord account you connected as a viewer. There the replies of
            the streamer&apos;s team stay.
          </li>
          <li>
            Event log and Discord server moderation log: what happened to your
            account (for example signing up or linking Discord) and in our
            Discord server is deleted from our database after 30 days. An
            entry our bot failed to post to our staff channels is deleted
            after 90 days, and one still waiting to be posted stays until it
            is handled. The text of edited and deleted messages is always
            removed after 30 days, or right away if you delete your account
            while your Discord account is linked. Copies already posted in our
            staff channels stay until a moderator removes them.
          </li>
          <li>
            Changes our team makes to the settings of our Discord server:
            deleted after 1 year.
          </li>
          <li>
            Your connected Twitch and Discord account: until you undo the
            connection or delete your StreamWizard account.
          </li>
          <li>
            Roles our bot gave you in a streamer&apos;s server: as long as you
            have the role, and 7 days after it is off. If you leave the server,
            a role from channel points or a workflow waits for you until its end
            date, or 180 days if it has none. A role that waits until you
            connect your accounts: 30 days for channel points, 7 to 180 days
            from a workflow. That our bot changed a role of yours: 1 day.
          </li>
          <li>
            How you joined a streamer&apos;s server: your Discord ID is deleted
            when you leave. That somebody joined and left, when, and through
            which link stays, without who it was. An invite link that stopped
            working and brought nobody in is deleted after 1 day. The others
            stay, with the Discord ID of who made them, until we delete
            everything about the server.
          </li>
          <li>
            Voice channels our bot made for you: deleted with the channel. Your
            remembered channel settings stay until you use /voice-reset in your
            channel, the streamer deletes that lobby, or we delete everything
            about the server. A block on renaming channels stays until the
            streamer&apos;s team takes it off.
          </li>
          <li>
            What our bot posted in streamers&apos; servers: we delete our record
            of it after 90 days, and of a planned stream 30 days after it
            started. The messages themselves stay in Discord until somebody
            deletes them there.
          </li>
          <li>
            How busy a streamer&apos;s Discord server is, in totals without
            anybody&apos;s name or ID: 90 days for totals per hour, 24 months
            for totals per day, channel, emoji and stream.
          </li>
          <li>
            How active you are in a streamer&apos;s Discord server, if they
            count per member: 90 days, or less when you leave the server, use
            /privacy delete, or the streamer turns it off.
          </li>
          <li>
            Your birthday in a streamer&apos;s Discord server: until you remove
            it or leave the server.
          </li>
          <li>
            How active you are in our own Discord server: 13 months, or until
            you leave or use /privacy delete.
          </li>
          <li>
            That you don&apos;t want to be counted in a server: until you change
            that, or until we delete everything about the server.
          </li>
          <li>
            A Discord server that our bot left: everything we saved about it,
            ticket files included, is deleted 30 days later, or right away if
            the streamer chooses that, deletes their account, or another account
            adds our bot to that server. Only workflow run history and the
            connections viewers made keep their own period. When a streamer may
            no longer use the bot, it leaves their server about 14 days later.
            If our team turns it off in a server, it leaves right away.
          </li>
          <li>
            Discord servers we don&apos;t allow our bot in: the ID of the
            server, the reason and who on our team decided it, for as long as
            that is so.
          </li>
          <li>
            What our team does with your account in our admin tool, such as
            resetting your authenticator or opening your Cloud OBS: who did
            what and when, deleted after 1 year. If you delete your account,
            only its internal ID stays in this log until then, without your
            name or email address.
          </li>
          <li>
            Permanently banned accounts: deleted 90 days after the ban. We
            keep your Twitch and Discord IDs, the reason and the dates for as
            long as the ban stands, so the account can&apos;t sign up again.
          </li>
          <li>
            Alerts and backup reports about our own servers: deleted after 90
            days.
          </li>
          <li>Error reports (Sentry): retained for 90 days.</li>
          <li>Server logs: retained for 30 days.</li>
        </ul>
        <p className="text-muted-foreground leading-relaxed mt-4">
          You can delete your account at any time from{" "}
          <Link
            href="/dashboard/settings/account"
            rel="nofollow"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Settings → Account
          </Link>
          , or by emailing{" "}
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            {CONTACT_EMAIL}
          </a>
          . Step-by-step instructions and the full list of what gets deleted
          are on our{" "}
          <Link
            href="/data-deletion"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            data deletion page
          </Link>
          .
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          6. Your Rights Under GDPR
        </h2>
        <p className="text-muted-foreground leading-relaxed mb-4">
          As a data subject under the GDPR you have the following rights:
        </p>
        <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside">
          <li>
            <span className="text-foreground font-medium">Access</span> —
            request a copy of the personal data we hold about you.
          </li>
          <li>
            <span className="text-foreground font-medium">Rectification</span> —
            request correction of inaccurate data.
          </li>
          <li>
            <span className="text-foreground font-medium">Erasure</span> —
            request deletion of your personal data (&quot;right to be forgotten&quot;).
          </li>
          <li>
            <span className="text-foreground font-medium">Restriction</span> —
            request that we limit how we use your data.
          </li>
          <li>
            <span className="text-foreground font-medium">Portability</span> —
            receive your data in a structured, machine-readable format.
          </li>
          <li>
            <span className="text-foreground font-medium">Objection</span> —
            object to processing based on legitimate interest.
          </li>
        </ul>
        <p className="text-muted-foreground leading-relaxed mt-4">
          To exercise any of these rights, email{" "}
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            {CONTACT_EMAIL}
          </a>
          . We will respond within 30 days. You also have the right to lodge a
          complaint with a supervisory authority — in the Netherlands, the{" "}
          <Link
            href="https://www.autoriteitpersoonsgegevens.nl"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Autoriteit Persoonsgegevens ↗
          </Link>
          .
        </p>
        <p className="text-muted-foreground leading-relaxed mt-4">
          Do you only know us from a streamer&apos;s Discord server, and
          have no StreamWizard account? You have the same rights. You can
          undo the connection between Twitch and Discord yourself on{" "}
          <Link
            href="/discord/link"
            rel="nofollow"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            the page where you made it
          </Link>
          .
        </p>
        <p className="text-muted-foreground leading-relaxed mt-4">
          In a server with our bot,{" "}
          <span className="text-foreground font-medium">/privacy</span>{" "}
          shows what we keep about you there. You can delete your numbers and
          your birthday, stop the counting, and download what we have. You don&apos;t need a
          StreamWizard account for it, and only you see the answers. For
          tickets, for a server you already left, or for anything else, email us
          with your Discord ID, or ask the streamer. We may ask you to show that
          the Discord account is yours.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          7. Cookies &amp; Browser Storage
        </h2>
        <p className="text-muted-foreground leading-relaxed mb-4">
          We use the following browser storage:
        </p>
        <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside">
          <li>
            <span className="text-foreground font-medium">
              Authentication cookies
            </span>{" "}
            (Supabase) — strictly necessary to keep you signed in. These cannot
            be disabled without breaking the service.
          </li>
          <li>
            <span className="text-foreground font-medium">
              Analytics storage
            </span>{" "}
            (PostHog) — not a cookie: one entry in your browser&apos;s local
            storage holding a random device ID, only written if you accept
            analytics. It is how we recognise your browser on your next visit.
            It never leaves your browser as a cookie; analytics requests go to
            our own domain and carry the ID in the request body. If you
            decline, no analytics storage or identifier is written at all.
          </li>
          <li>
            <span className="text-foreground font-medium">Consent record</span>{" "}
            (PostHog) — one entry in your browser&apos;s local storage that
            remembers whether you accepted or declined analytics, so we do not
            ask on every visit. Stored either way you answer; it contains no
            identifier.
          </li>
          <li>
            <span className="text-foreground font-medium">
              Preference cookie
            </span>{" "}
            (StreamWizard) — <code>sidebar_state</code> remembers whether you
            collapsed the dashboard sidebar. Kept for 7 days, used for nothing
            else.
          </li>
          <li>
            <span className="text-foreground font-medium">Discord cookies</span>{" "}
            (StreamWizard). Strictly necessary. When you add our bot to a
            server, or connect or disconnect Twitch and Discord as a viewer,
            they remember for 10 minutes that it was you who started it, and
            which Discord and Twitch accounts Discord told us about.
          </li>
        </ul>
        <p className="text-muted-foreground leading-relaxed mt-4">
          We do not use advertising, remarketing, or third-party tracking
          cookies, and PostHog sets no cookies of its own. We honour the
          Global Privacy Control browser signal as a decline. Changed your
          mind about analytics? Cookie settings in the footer clears your
          choice and asks again.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          8. International Data Transfers
        </h2>
        <p className="text-muted-foreground leading-relaxed mb-4">
          Most personal data is processed within the EU/EEA (Supabase EU region,
          Hetzner Germany, PostHog EU region). However, some data may be
          transferred outside the EEA:
        </p>
        <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside mb-4">
          <li>
            <span className="text-foreground font-medium">
              PostHog Inc. (US)
            </span>{" "}
            — covered by a signed Data Processing Agreement, EU Standard
            Contractual Clauses (Module 2, Commission Decision 2021/914), and
            PostHog&apos;s self-certification under the EU-US Data Privacy Framework.
          </li>
          <li>
            <span className="text-foreground font-medium">
              Cloudflare, Inc. (US)
            </span>{" "}
            — covered by Cloudflare&apos;s Data Processing Addendum, which
            includes the EU Standard Contractual Clauses.
          </li>
          <li>
            <span className="text-foreground font-medium">
              Twitch Interactive, Inc. (US)
            </span>{" "}
            — data shared as part of OAuth authentication is governed by
            Twitch&apos;s own Privacy Policy and their EU data transfer mechanisms.
          </li>
          <li>
            <span className="text-foreground font-medium">
              Discord Inc. (US)
            </span>{" "}
            — data shared through our Discord server and bot is governed by
            Discord&apos;s own Privacy Policy and their EU data transfer
            mechanisms.
          </li>
        </ul>
        <p className="text-muted-foreground leading-relaxed">
          We do not transfer personal data to any other countries outside the
          EEA without adequate safeguards in place.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          9. Changes to This Policy
        </h2>
        <p className="text-muted-foreground leading-relaxed">
          We may update this Privacy Policy from time to time. When we do, we
          will update the &quot;Last updated&quot; date at the top of this page. We
          encourage you to review this page periodically. Continued use of the
          service after changes constitutes acceptance of the updated policy.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">10. Contact</h2>
        <p className="text-muted-foreground leading-relaxed">
          For any privacy-related questions or to exercise your GDPR rights,
          contact us at{" "}
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            {CONTACT_EMAIL}
          </a>
          .
        </p>
      </section>

      <LegalNotice variant="normal" />

      <div className="mt-16 pt-8 border-t border-border">
        <Link
          href="/terms-of-service"
          className="text-sm text-muted-foreground hover:text-foreground transition-colors underline underline-offset-4"
        >
          Read our Terms of Service →
        </Link>
      </div>
    </>
  );
}

function GenZContent() {
  return (
    <>
      <h1 className="text-4xl font-bold mb-2">Privacy Policy 🔒</h1>
      <p className="text-sm text-muted-foreground mb-12">
        last updated: {LAST_UPDATED} (yes we actually update it fr)
      </p>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          1. who even are we 👀
        </h2>
        <p className="text-muted-foreground leading-relaxed">
          StreamWizard is a Twitch tool for streamers. run by J. van der Wit,
          servers living their best life in Germany (Hetzner). hit us up at{" "}
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            {CONTACT_EMAIL}
          </a>{" "}
          if u got beef (or just questions, that&apos;s fine too).
        </p>
        <p className="text-muted-foreground leading-relaxed mt-4">
          streamers can put our bot in their own Discord server. what it does
          there (which roles u get, what tickets are about, who answers them) is
          their call, we do the work for them. connecting ur Twitch to ur
          Discord works the same everywhere, so that one&apos;s on us. questions
          or requests? come to us for both.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          2. what data we&apos;re holding 💾
        </h2>

        <h3 className="text-lg font-medium mb-2">ur account stuff</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          when u log in via Twitch we get ur Twitch ID, display name, email, pfp
          URL, and OAuth tokens (encrypted, we&apos;re not animals). we only ask for
          the scopes we actually need. no weird scope grabs.
        </p>

        <h3 className="text-lg font-medium mb-2">the stuff u make</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          clip folders, overlays, widget configs, workflows — all that. it&apos;s yours.
          we just hold it for you.
        </p>
        <p className="text-muted-foreground leading-relaxed mb-4">
          our bot in ur Discord servers counts too: we save how u set it up, the
          server&apos;s ID, name and icon, which Discord account added the bot,
          and what the bot posted there. want alerts for other Twitch channels?
          we save their Twitch ID, public name and pic. our team can see which
          servers use the bot, who added it and what&apos;s broken there.
        </p>

        <h3 className="text-lg font-medium mb-2">ur clips on our site 🎬</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          our home, clips and overlays pages show popular clips from streamers
          who use StreamWizard. if one of urs is in there, people see the clip,
          its title and views, ur channel name and who clipped it. not into
          that? turn off &quot;Show my clips on streamwizard.org&quot; in
          Settings → Preferences and they&apos;re out.
        </p>

        <h3 className="text-lg font-medium mb-2">workflows u share 📚</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          share a workflow in the public library and everyone can see its name,
          ur description, and every step with its settings and texts. ur Twitch
          name only shows if u switch that on. our team checks each one first
          and can see who sent it. take it out whenever u want. it also goes
          when u delete the workflow or ur account. copies other streamers
          already made are theirs and stay.
        </p>

        <h3 className="text-lg font-medium mb-2">what workflows did ⚙️</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          when something in a streamer&apos;s channel or Discord server kicks
          off one of their workflows, we save that run so they can see what
          happened: what started it + what every step did. if a viewer or
          someone in the server started it, that means their Twitch or Discord
          name and ID, and what they typed with it (a chat message, a Discord
          command, or the text with a cheer, sub or channel point reward). if a
          step looks a viewer up, what it found is in there too, like how long
          they&apos;ve followed, or which Discord account goes with their
          Twitch. the streamer sees it in their dashboard, and our team can when
          we&apos;re helping them out.
        </p>

        <h3 className="text-lg font-medium mb-2">ur comments 💬</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          comment on a post and we store the text, the time and ur account.
          once we approve it, everyone can read it with ur Twitch name on it.
          we also keep which comments u reported, how often u posted lately,
          if ur comments need approval first, and if u got blocked from
          commenting.
        </p>

        <h3 className="text-lg font-medium mb-2">ur GPS (IRL) 📍</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          open a GPS overlay on ur phone and allow location, and ur phone
          sends us where it is: latitude, longitude, altitude, speed, heading,
          GPS accuracy and the time. no GPS overlay open or no permission =
          nothing. we pass it straight to ur own overlays so the IRL widgets
          work. we only save it while ur live on Twitch, tagged with ur
          account ID and that stream, about once a second while u move and
          once every 10 seconds while u stand still. before u go live or after
          u end the stream? ur overlays still get it, we save nothing. we use
          the saved track to fix and improve the GPS widgets (like the distance
          counter). it&apos;s in ur data download too.
        </p>
        <p className="text-muted-foreground leading-relaxed mb-4">
          the Walking stats template can show ur town and the weather. for
          that, the browser running ur overlay sends ur coordinates (rounded
          to a few metres) straight to{" "}
          <Link
            href="https://osmfoundation.org/wiki/Privacy_Policy"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            OpenStreetMap Nominatim ↗
          </Link>{" "}
          (place name) and{" "}
          <Link
            href="https://open-meteo.com/en/terms"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Open-Meteo ↗
          </Link>{" "}
          (weather). they&apos;re their own thing, not us: they see that
          browser&apos;s IP too, and their privacy policies apply. turn off
          the location or weather field in the widget settings and those
          requests stop. custom widgets u add can do the same.
        </p>

        <h3 className="text-lg font-medium mb-2">IRL streams</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          sending an IRL stream to our servers? we save when it started +
          ended, the protocol, the IP it came from, and how the connection was
          doing (bitrate, packet loss). it&apos;s so streams stay stable and we
          can help when one drops.
        </p>

        <h3 className="text-lg font-medium mb-2">
          diagnostics from the phone app 🩺
        </h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          something broke in the StreamWizard Live app? u can send us
          diagnostics from ur phone. nothing leaves it till u tap Send, and u
          pick what goes in: app version, phone model + Android version, what
          the app logged, crash reports + why the app stopped, ur app
          settings, how the phone was doing (battery, heat, free storage), ur
          carriers + if wifi or a VPN was on, and a note from u. location
          stays out unless u add it to that one report: then we also get cell
          ids and sometimes the GPS route of a test stream, so yeah, where u
          were. our team reads it next to what our servers saved about ur
          streams at that time, to find out what went wrong. we log who on our
          team opened it.
        </p>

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
          <li>
            <span className="font-medium text-foreground">workflows.</span>{" "}
            if the streamer made a workflow for it, we save it when u use a
            command, press a button, join, get or lose a role, or connect ur
            Twitch. that includes ur Discord name and ID, and what u typed with
            a command. more in &quot;what workflows did&quot; above.
          </li>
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
          when they turn that on, our bot also reads the messages of the 30 days
          before, one time, in the same channels, and adds them to those totals. we
          don&apos;t save the messages or who wrote them.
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
          <span className="text-foreground font-medium">birthdays.</span> if the
          streamer has birthdays on, u can tell the bot when urs is. only u can
          fill it in. we save ur Discord ID, the day and the month. no year, so
          we don&apos;t know how old u are. on the day the bot can post a message
          with ur name and give u a role, and everybody in that server sees it.
          if the streamer allows it, everybody there can also ask the bot whose
          birthday is next. remove it or leave the server and it&apos;s gone.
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

        <h3 className="text-lg font-medium mb-2">analytics</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          we use PostHog to see what pages people visit + where they click. ur
          IP gets dropped at the door, never stored with analytics. once ur
          logged in (and u said yes to cookies) we link ur PostHog profile to
          ur account ID, with ur Twitch ID + display name, so we can
          understand what&apos;s cooked vs what slaps. EU region only. said no to
          cookies? then it&apos;s cookieless mode: no cookies, no profile, we just
          count page views, clicks + what happens on a page (how far ppl read,
          which demo they try). nothing traces back to u.
          separate thing: our servers log what u do with ur account (logging
          in, opening the dashboard (once a day, we keep the date of ur last
          visit for that), finishing onboarding, making or saving an overlay, making,
          changing, testing or sharing a workflow, uploading stuff, syncing
          clips, starting Cloud OBS, ur plan starting or ending, something
          giving an error, an overlay of urs loading in OBS) so
          we know what actually gets used + what&apos;s broken. for errors
          it&apos;s only which part and what kind, never what u typed. a login
          that fails gets counted too, with no account on it if we can&apos;t
          tell whose it was. that happens whether u said yes to cookies or not. it&apos;s tied to ur account ID, never ur IP
          or location. for workflows we note what starts it + which kinds of
          steps are in it, never the name, ur texts or ur viewers. we also
          count how often ur workflows and their steps run, and if it worked.
          for a few
          big moments (signing up, syncing clips, ur first overlay going live in
          OBS, making an overlay or a clip folder, linking Discord) we keep a PostHog profile with ur account
          ID + email + Twitch display name (so emails can say hey to u by
          name) + when u first did each setup step (so we only nag about
          what's left) (+ ur yes/no on marketing email),
          cookies or not. it&apos;s never
          glued to ur cookieless browsing if u said no to cookies. delete ur
          account and the email + name are gone from it. when u
          make an account we also note how u found us: the site that sent u
          (just the domain, like google.com), campaign tags in the link
          (utm_source etc), the first page u opened and which login button u
          hit. ur browser only keeps that in memory, no cookie. no yes to
          cookies = ur browsing never gets linked to u, period. we also copy a few account facts from
          our database into PostHog: when u signed up, ur plan, if u finished
          onboarding, affiliate/partner or not, and how much stuff u made
          (overlays, clips, Cloud OBS, files). for workflows: how many u have,
          if they&apos;re on, and which kinds of steps are in them + in what
          order. never ur email, name, Twitch
          login or anything u typed. delete ur account and it&apos;s gone from
          there at the next daily sync. don&apos;t want it? u can object, see ur
          rights below. said yes to cookies? PostHog also records session
          replays: what the page looked like + where u clicked, so we can see
          where people get stuck. everything u type and all text about u or ur
          stuff (Twitch name, clip + overlay titles, chat) is masked before it
          leaves ur browser. only our own words (step titles, button labels)
          stay readable. images + video left out. said no (or didn&apos;t
          answer yet)? nothing gets recorded. bots too: when a crawler (Google, ChatGPT and friends)
          reads a public page we note which page + which bot. no IP.
        </p>
        <p className="text-muted-foreground leading-relaxed mb-4">
          sometimes the dashboard asks u a quick question, like what kept u
          from getting an overlay on stream. answering is optional. if u do,
          we keep the answer with ur account and PostHog counts which option u
          picked, same deal as the account stuff above (cookie answer or not,
          and objecting stops it). anything u type in the optional box stays
          in our own database, never goes to PostHog, and is gone after 1
          year, or sooner if u delete ur account.
        </p>

        <h3 className="text-lg font-medium mb-2">emails we send 📬</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          two kinds, both sent through PostHog (EU) to the email on ur Twitch
          account. service emails are about ur own account, like a nudge when
          u started an overlay but it never went live. no offers in those, and
          they have an unsubscribe link. marketing emails (new stuff, tips,
          the odd deal) only if u said yes, in ur dashboard or in Settings. we
          save ur answer with when, where and the exact wording u saw. changed
          ur mind? flip it off in Settings or hit unsubscribe in any email and
          it stops right away (an unsubscribe shows up in ur Settings too).
          service and marketing emails each have their own unsubscribe, so
          leaving one doesn&apos;t touch the other. we don&apos;t track opens
          or clicks. and no
          marketing in ur Discord DMs, ever.
        </p>

        <h3 className="text-lg font-medium mb-2">when things go wrong 💀</h3>
        <p className="text-muted-foreground leading-relaxed mb-4">
          Sentry catches app errors. it might grab ur account ID, browser type,
          OS, and the URL that caused the chaos. no passwords, no payment info.
          just vibes and stack traces. errors in our Discord bot, and in what
          our site and servers do for it, can also hold the ID of a server,
          channel, message or ticket and ur Discord ID, but not the text of ur
          messages. said yes to cookies? Sentry might also record a replay of a
          visit where something breaks so we can see how the bug happened. all
          text is masked, images + video blocked. said no? zero replays.
        </p>

        <h3 className="text-lg font-medium mb-2">server logs</h3>
        <p className="text-muted-foreground leading-relaxed">
          our servers log IP addresses, request timestamps, HTTP methods, and
          status codes. purely for security. not shared. not sold. not vibed
          with by randos.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          3. why we even process ur data 🤔
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-muted-foreground border-collapse">
            <thead>
              <tr className="border-b border-border">
                <th className="text-left py-2 pr-4 font-medium text-foreground">
                  what we&apos;re doing
                </th>
                <th className="text-left py-2 pr-4 font-medium text-foreground">
                  legal reason (GDPR Art. 6)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              <tr>
                <td className="py-2 pr-4">
                  running the actual service (auth, features)
                </td>
                <td className="py-2">contract performance (Art. 6(1)(b))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  showing ur live GPS on ur overlays
                </td>
                <td className="py-2">contract performance (Art. 6(1)(b))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  showing popular clips on our site (u can turn it off)
                </td>
                <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">showing the comments u post</td>
                <td className="py-2">contract performance (Art. 6(1)(b))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  showing streamers what their workflows did, and which viewer
                  started them
                </td>
                <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  saving ur GPS track while live, to fix the GPS widgets
                </td>
                <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  analytics so we stop shipping L updates
                </td>
                <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  catching errors before they go viral
                </td>
                <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">keeping the bad guys out</td>
                <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  checking comments + reports, and blocking trolls
                </td>
                <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">emails about ur own account</td>
                <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">marketing emails (only if u said yes)</td>
                <td className="py-2">consent (Art. 6(1)(a))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">remembering ur support tickets</td>
                <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">keeping our Discord safe (mod log)</td>
                <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  counting how active ppl are in our own Discord
                </td>
                <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  running our bot in a Discord server, for the streamer who
                  added it
                </td>
                <td className="py-2">contract performance (Art. 6(1)(b))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  running our bot for the ppl in that server: tickets, roles,
                  invite links, voice channels, workflows, birthdays and
                  activity numbers
                </td>
                <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
              </tr>
              <tr>
                <td className="py-2 pr-4">
                  connecting ur Twitch and Discord as a viewer, and asking
                  Twitch what u are in a streamer&apos;s channel
                </td>
                <td className="py-2">consent (Art. 6(1)(a))</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          4. companies we fw (the trusted ones) 🤝
        </h2>
        <p className="text-muted-foreground leading-relaxed mb-4">
          we share data with these guys. the ones working for us have proper
          data processing agreements, Twitch and Discord go by their own
          privacy policies. no randos. no sketchy stuff.
        </p>
        <ul className="space-y-4 text-muted-foreground">
          <li>
            <span className="font-medium text-foreground">Supabase</span> — auth
            + database + the diagnostics files u send, chilling in the EU.{" "}
            <Link
              href="https://supabase.com/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              their privacy policy ↗
            </Link>
          </li>
          <li>
            <span className="font-medium text-foreground">PostHog Inc.</span> —
            analytics + sending our emails. EU region (eu.i.posthog.com). they can
            process data in the US but it&apos;s covered by a signed DPA, Standard
            Contractual Clauses, and the EU-US Data Privacy Framework. we did
            the paperwork fr.{" "}
            <Link
              href="https://posthog.com/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              their privacy policy ↗
            </Link>
          </li>
          <li>
            <span className="font-medium text-foreground">Sentry</span> —
            catches errors so we know when things go boom.{" "}
            <Link
              href="https://sentry.io/privacy/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              their privacy policy ↗
            </Link>
          </li>
          <li>
            <span className="font-medium text-foreground">
              Hetzner Online GmbH
            </span>{" "}
            — our German server landlords.{" "}
            <Link
              href="https://www.hetzner.com/legal/privacy-policy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              their privacy policy ↗
            </Link>
          </li>
          <li>
            <span className="font-medium text-foreground">
              Cloudflare, Inc.
            </span>{" "}
            — sits in front of our site, so it sees ur IP. also stores the
            files u upload + images from tickets, in our Discord and in
            streamers&apos; servers.{" "}
            <Link
              href="https://www.cloudflare.com/privacypolicy/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              their privacy policy ↗
            </Link>
          </li>
          <li>
            <span className="font-medium text-foreground">
              Twitch Interactive, Inc.
            </span>{" "}
            — OAuth login provider. ur Twitch usage is covered by Twitch&apos;s own
            policy, not ours. connected Discord as a viewer? then we ask
            Twitch if u follow, sub to, mod or are a VIP of a channel.{" "}
            <Link
              href="https://www.twitch.tv/p/en/legal/privacy-notice/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              their privacy policy ↗
            </Link>
          </li>
          <li>
            <span className="font-medium text-foreground">Discord Inc.</span> —
            our server + bot live there, and the bot is in the servers of
            streamers who added it too. link Discord and they tell us who u are.
            whatever our bot posts is stored by Discord too: go-live posts,
            clips and recaps with the name of who made a clip, planned streams,
            welcome messages, tickets, log entries, DMs, and what ur
            own workflows post there.{" "}
            <Link
              href="https://discord.com/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
            >
              their privacy policy ↗
            </Link>
          </li>
        </ul>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          5. how long we keep ur stuff ⏳
        </h2>
        <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside">
          <li>
            account + app data: kept while ur account&apos;s alive. when u close
            it, we purge it from active systems AND backups within 3 months.
            actually gone, not vibes.
          </li>
          <li>
            ghosted us for 24 months (no sign-in, no stream with StreamWizard)?
            we delete ur account + data, same as if u did it urself. we email u
            30 days before. sign in once and it stays. got an active plan, or no
            email we can warn u on? then this doesn&apos;t touch u.
          </li>
          <li>
            disconnected us on Twitch? we email u, and 7 days later ur account +
            data go. sign in again before then and nothing happens.
          </li>
          <li>
            analytics (PostHog): anything tied to ur account gets deleted 12
            months after u last showed up. the email + display name on ur
            PostHog profile go the moment u delete ur account. ur yes/no on marketing email stays
            while ur account does and goes with it. anonymous aggregate stats that
            can&apos;t trace back to u can stick around up to 7 years.
          </li>
          <li>session replays (PostHog): gone after 30 days.</li>
          <li>
            answers to dashboard questions: the option u picked stays with ur
            account and goes when it goes. anything u typed: gone after 1 year.
          </li>
          <li>feedback u send us from the dashboard: gone after 1 year.</li>
          <li>
            comments: they stay until u delete them, we take them out, or u
            delete ur account. ur reports, limits and any block go with ur
            account.
          </li>
          <li>
            stuff that happens on ur channel (follows, subs, bits, raids,
            channel points) + the name of who did it: gone after 180 days.
            whatever they typed with it: 30 days.
          </li>
          <li>
            IRL streams: the IP is gone 30 days after the stream ended, the
            connection numbers 30 days after we took them. the record of the
            stream itself: 90 days.
          </li>
          <li>
            public Twitch stuff we look up for ur overlays (names + pics of
            ppl in ur chat, badges, emotes): we use a copy for 7 days max and
            it&apos;s gone 1 day after that.
          </li>
          <li>
            workflow run history: stays for as many days as the streamer&apos;s
            plan gives (7 on the free one), then it&apos;s gone. also gone when
            they delete the workflow or their account.
          </li>
          <li>
            GPS readings: gone 30 days after we save them, or straight away if
            u delete ur account.
          </li>
          <li>
            diagnostics u send from the phone app: gone 30 days after u send
            them, or straight away if u delete ur account.
          </li>
          <li>
            support tickets: chats, images + ur feedback comment get deleted 12
            months after the ticket closes (the star rating stays, as a number,
            and so do the dates and the Discord name and ID of who took and who
            closed the ticket. closed it urself? then that&apos;s u). delete ur
            account with Discord linked and ur ticket messages get anonymised,
            ur comment + images removed. our replies stay. all of this goes for
            tickets in a streamer&apos;s server too, and for the Discord account
            u connected as a viewer. there the replies of the streamer&apos;s
            team stay.
          </li>
          <li>
            event log + Discord mod log: what happened to ur account (signing
            up, linking Discord) and in our server is gone from our database
            after 30 days. if our bot failed to post an entry to the staff
            channels it&apos;s 90 days, and one still waiting to be posted
            stays until that&apos;s done. message text always goes after 30
            days, or straight away if u delete ur account with Discord linked.
            posts already in the staff channels stay until a mod cleans them
            up.
          </li>
          <li>
            changes our team makes to our Discord server settings: gone after
            1 year.
          </li>
          <li>
            ur connected Twitch and Discord: until u undo the connection or
            delete ur StreamWizard account.
          </li>
          <li>
            roles our bot gave u in a streamer&apos;s server: as long as u have
            the role, and 7 days after it is off. leave the server and a role
            from channel points or a workflow waits for u until its end date, or
            180 days if it has none. a role that waits until u connect ur
            accounts: 30 days for channel points, 7 to 180 days from a workflow.
            that our bot changed a role of urs: 1 day.
          </li>
          <li>
            how u joined a streamer&apos;s server: ur Discord ID is gone when u
            leave. that somebody joined and left, when, and through which link
            stays, without who it was. an invite link that stopped working and
            brought nobody in is gone after 1 day. the others stay, with the
            Discord ID of who made them, until we delete everything about the
            server.
          </li>
          <li>
            voice channels our bot made for u: gone with the channel. ur
            remembered channel settings stay until u use /voice-reset in ur
            channel, the streamer deletes that lobby, or we delete everything
            about the server. a block on renaming channels stays until the
            streamer&apos;s team takes it off.
          </li>
          <li>
            what our bot posted in streamers&apos; servers: our record of it is
            gone after 90 days, and of a planned stream 30 days after it
            started. the messages themselves stay in Discord until somebody
            deletes them there.
          </li>
          <li>
            how busy a streamer&apos;s Discord server is, in totals without
            anybody&apos;s name or ID: 90 days for totals per hour, 24 months
            for totals per day, channel, emoji and stream.
          </li>
          <li>
            how active u are in a streamer&apos;s Discord server, if they count
            per member: 90 days, or shorter if u leave the server, use /privacy
            delete, or the streamer turns it off.
          </li>
          <li>
            ur birthday in a streamer&apos;s Discord server: until u remove it
            or leave the server.
          </li>
          <li>
            how active u are in our own Discord: 13 months, or until u leave or
            use /privacy delete.
          </li>
          <li>
            that u don&apos;t want to be counted in a server: until u change
            that, or until we delete everything about the server.
          </li>
          <li>
            a Discord server that our bot left: everything we saved about it,
            ticket files included, is gone 30 days later, or straight away if
            the streamer picks that, deletes their account, or another account
            adds our bot to that server. only workflow run history and the
            connections viewers made keep their own time. when a streamer
            can&apos;t use the bot any more, it leaves their server about 14
            days later. if our team turns it off in a server, it leaves right
            away.
          </li>
          <li>
            Discord servers we don&apos;t allow our bot in: the ID of the
            server, the reason and who on our team decided it, for as long as
            that&apos;s so.
          </li>
          <li>
            what our team does with ur account in our admin tool (resetting ur
            authenticator, opening ur Cloud OBS): who did what + when, gone
            after 1 year. delete ur account and only its internal ID stays in
            there till then, no name, no email.
          </li>
          <li>
            got permanently banned? ur account is deleted 90 days after the
            ban. we keep ur Twitch + Discord IDs, the reason and the dates for
            as long as the ban stands, so u can&apos;t just sign up again.
          </li>
          <li>alerts + backup reports about our own servers: gone after 90 days.</li>
          <li>error reports (Sentry): 90 days.</li>
          <li>server logs: 30 days.</li>
        </ul>
        <p className="text-muted-foreground leading-relaxed mt-4">
          want out? hit{" "}
          <Link
            href="/dashboard/settings/account"
            rel="nofollow"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Settings → Account
          </Link>{" "}
          and delete ur account, or email{" "}
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            {CONTACT_EMAIL}
          </a>
          . we&apos;ll sort it. no cap. the full how-to + what gets deleted
          lives on the{" "}
          <Link
            href="/data-deletion"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            data deletion page
          </Link>
          .
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          6. ur rights (they&apos;re real, use them) ✊
        </h2>
        <p className="text-muted-foreground leading-relaxed mb-4">
          GDPR gives u actual rights and we have to honour them. here&apos;s the
          list:
        </p>
        <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside">
          <li>
            <span className="text-foreground font-medium">Access</span> — ask us
            what data we have on u.
          </li>
          <li>
            <span className="text-foreground font-medium">Rectification</span> —
            something wrong? we fix it.
          </li>
          <li>
            <span className="text-foreground font-medium">Erasure</span> — the
            right to be forgotten. it&apos;s a thing. use it.
          </li>
          <li>
            <span className="text-foreground font-medium">Restriction</span> —
            tell us to chill on how we use ur data.
          </li>
          <li>
            <span className="text-foreground font-medium">Portability</span> —
            get ur data in a format u can actually use.
          </li>
          <li>
            <span className="text-foreground font-medium">Objection</span> —
            disagree with how we&apos;re processing ur data? say so.
          </li>
        </ul>
        <p className="text-muted-foreground leading-relaxed mt-4">
          email{" "}
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            {CONTACT_EMAIL}
          </a>{" "}
          to use any of these. we respond within 30 days. if we&apos;re being
          cooked about it u can also complain to the{" "}
          <Link
            href="https://www.autoriteitpersoonsgegevens.nl"
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            Autoriteit Persoonsgegevens ↗
          </Link>{" "}
          (Dutch data watchdog, they&apos;re based).
        </p>
        <p className="text-muted-foreground leading-relaxed mt-4">
          only know us from a streamer&apos;s Discord server and no
          StreamWizard account? same rights. undo the connection between
          Twitch and Discord urself on{" "}
          <Link
            href="/discord/link"
            rel="nofollow"
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            the page where u made it
          </Link>
          .
        </p>
        <p className="text-muted-foreground leading-relaxed mt-4">
          in a server with our bot,{" "}
          <span className="text-foreground font-medium">/privacy</span>{" "}
          shows what we keep about u there. u can delete ur numbers and
          birthday, stop the counting, and download what we have. no StreamWizard account needed,
          and only u see the answers. for tickets, a server u already left, or
          anything else: email us with ur Discord ID, or ask the streamer. we
          might ask u to show that the Discord account is urs.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          7. cookies &amp; browser storage 🍪
        </h2>
        <p className="text-muted-foreground leading-relaxed mb-4">
          here&apos;s what&apos;s living in ur browser:
        </p>
        <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside">
          <li>
            <span className="text-foreground font-medium">auth cookies</span>{" "}
            (Supabase) — keeps u logged in. strictly necessary. turning these
            off breaks everything and that&apos;s on u.
          </li>
          <li>
            <span className="text-foreground font-medium">
              analytics storage
            </span>{" "}
            (PostHog) — not even a cookie. one local storage entry with a
            random device ID, only if u accepted. that&apos;s how we know
            it&apos;s u again next time. stays in ur browser, the ID travels in
            the request body to our own domain. declined? zero analytics
            storage, zero identifiers. fr.
          </li>
          <li>
            <span className="text-foreground font-medium">consent record</span>{" "}
            (PostHog) — one local storage entry that remembers if u said yes or
            no, so we don&apos;t ask every single time. saved either way. no
            identifier in it.
          </li>
          <li>
            <span className="text-foreground font-medium">preference cookie</span>{" "}
            (StreamWizard) — <code>sidebar_state</code> remembers if u collapsed
            the dashboard sidebar. 7 days. that&apos;s literally it.
          </li>
          <li>
            <span className="text-foreground font-medium">Discord cookies</span>{" "}
            (StreamWizard). strictly necessary. when u add our bot to a server,
            or connect or disconnect Twitch and Discord as a viewer, they
            remember for 10 minutes that it was u who started it, and which
            Discord and Twitch accounts Discord told us about.
          </li>
        </ul>
        <p className="text-muted-foreground leading-relaxed mt-4">
          zero advertising cookies. zero remarketing. zero PostHog cookies,
          period. zero selling ur attention to randos. that&apos;s loser
          behavior ngl. wanna un-consent? cookie settings in the footer, one
          click, we ask again.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          8. data leaving the EU 🌍
        </h2>
        <p className="text-muted-foreground leading-relaxed mb-4">
          mostly ur data stays in the EU. but four companies process stuff in the
          US:
        </p>
        <ul className="space-y-2 text-muted-foreground leading-relaxed list-disc list-inside mb-4">
          <li>
            <span className="text-foreground font-medium">PostHog (US)</span> —
            covered by signed DPA + EU Standard Contractual Clauses (Module 2,
            Decision 2021/914) + EU-US Data Privacy Framework. we did the legal
            homework.
          </li>
          <li>
            <span className="text-foreground font-medium">Cloudflare (US)</span>{" "}
            — covered by their Data Processing Addendum + EU Standard
            Contractual Clauses.
          </li>
          <li>
            <span className="text-foreground font-medium">Twitch (US)</span> —
            their OAuth, their rules. covered by Twitch&apos;s own EU transfer
            mechanisms.
          </li>
          <li>
            <span className="text-foreground font-medium">Discord (US)</span> —
            same deal: their app, their rules, their own EU transfer mechanisms.
          </li>
        </ul>
        <p className="text-muted-foreground leading-relaxed">
          nobody else gets ur data outside the EEA. fr.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          9. if this policy changes 📝
        </h2>
        <p className="text-muted-foreground leading-relaxed">
          we&apos;ll update the date at the top. check back sometimes.
          continuing to use StreamWizard after changes means u accept the new
          version. we&apos;ll try to flag big changes tho, we&apos;re not sneaky
          about it.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          10. questions? concerns? just vibing? 💬
        </h2>
        <p className="text-muted-foreground leading-relaxed">
          slide into our inbox at{" "}
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
          >
            {CONTACT_EMAIL}
          </a>
          . we actually read these.
        </p>
      </section>

      <LegalNotice variant="genz" />

      <div className="mt-16 pt-8 border-t border-border">
        <Link
          href="/terms-of-service"
          className="text-sm text-muted-foreground hover:text-foreground transition-colors underline underline-offset-4"
        >
          Read our Terms of Service →
        </Link>
      </div>
    </>
  );
}

export function PrivacyPolicyContent() {
  return <LegalTabs normal={<NormalContent />} genz={<GenZContent />} />;
}
