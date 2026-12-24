import { LegalNotice } from "@/components/legal/legal-notice";
import { LegalTabs } from "@/components/legal/legal-tabs";
import { LEGAL_CONTACT_EMAIL } from "@/lib/public/legal";
import Link from "next/link";

const LAST_UPDATED = "24 December 2026";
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
          overlay configurations, widget settings, workflows, and related
          metadata.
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
          When something in a streamer&apos;s channel starts one of their
          workflows, we store that run so the streamer can see what happened:
          the event that started it, and the result of each step. If a viewer
          caused the event, this includes their Twitch username and user ID,
          and what they wrote with it, such as a chat message, or the text with
          a cheer, a subscription or a channel point reward. If a step looks up
          a viewer, it includes what it found, such as how long they have
          followed. The streamer sees this in their own dashboard, and our team
          can see it when we help them.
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
          events described under analytics below.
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
          reports. If you accept analytics, Sentry may also record a session
          replay of a visit where an error occurs, so we can see what led up
          to a bug. Replays mask all text and block images and video. If you
          decline, no replay is recorded.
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
            Cloudflare, so it sees your IP address. The files you upload and
            images from support tickets are stored there.{" "}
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
            Twitch&apos;s own privacy policy.{" "}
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
            our Discord server and bot. If you link Discord, Discord tells us
            who you are there. What our bot posts goes through Discord and is
            stored by it: go-live posts, support tickets, log entries, direct
            messages, and what your own workflows post to Discord.{" "}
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
            itself stays as an anonymous number. If you delete your account
            while your Discord account is linked, your messages in tickets are
            anonymised, your feedback comment and images removed. Replies from
            our team stay.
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
          when something in a streamer&apos;s channel kicks off one of their
          workflows, we save that run so they can see what happened: what
          started it + what every step did. if a viewer started it, that means
          their Twitch name and ID, and what they typed with it (a chat
          message, or the text with a cheer, sub or channel point reward). if
          a step looks a viewer up, what it found is in there too, like how
          long they&apos;ve followed. the streamer sees it in their dashboard,
          and our team can when we&apos;re helping them out.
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
          doing.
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
          just vibes and stack traces. said yes to cookies? Sentry might also
          record a replay of a visit where something breaks so we can see how
          the bug happened. all text is masked, images + video blocked. said
          no? zero replays.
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
            — sits in front of our site, so it sees ur IP. also stores the files
            u upload + images from support tickets.{" "}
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
            policy, not ours.{" "}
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
            our server + bot live there. link Discord and they tell us who u
            are. whatever our bot posts is stored by Discord too: go-live
            posts, support tickets, log entries, DMs, and what ur own workflows
            post there.{" "}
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
            months after the ticket closes (the star rating stays, as a
            number). delete ur account with Discord linked and ur ticket
            messages get anonymised, ur comment + images removed. our replies
            stay.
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
