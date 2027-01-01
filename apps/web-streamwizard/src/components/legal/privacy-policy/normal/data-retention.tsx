import Link from "next/link";
import { ContactLink } from "../contact-link";

export function DataRetention() {
  return (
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
        <ContactLink />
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
  );
}
