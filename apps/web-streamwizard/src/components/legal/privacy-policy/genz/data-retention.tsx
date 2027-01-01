import Link from "next/link";
import { ContactLink } from "../contact-link";

export function GenZDataRetention() {
  return (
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
        <ContactLink />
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
  );
}
