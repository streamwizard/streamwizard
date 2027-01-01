import { LegalNotice } from "@/components/legal/legal-notice";
import { LEGAL_CONTACT_EMAIL } from "@/lib/public/legal";
import Link from "next/link";

const LAST_UPDATED = "25 December 2026";
const LINK_CLASS =
  "text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors";
const LIST_CLASS =
  "space-y-2 text-muted-foreground leading-relaxed list-disc list-inside";

function ContactEmail() {
  return (
    <a href={`mailto:${LEGAL_CONTACT_EMAIL}`} className={LINK_CLASS}>
      {LEGAL_CONTACT_EMAIL}
    </a>
  );
}

export function DataDeletionContent() {
  return (
    <>
      <h1 className="text-4xl font-bold mb-2">Delete your data</h1>
      <p className="text-sm text-muted-foreground mb-12">
        Last updated: {LAST_UPDATED}
      </p>

      <p className="text-muted-foreground leading-relaxed">
        You can delete your StreamWizard account and the data that belongs to
        it at any time, in two ways: yourself from{" "}
        <span className="text-foreground font-medium">
          Settings → Account
        </span>{" "}
        in the app, or by emailing <ContactEmail />. Both remove the same data.
      </p>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          1. Delete it yourself (fastest)
        </h2>
        <ol className="space-y-2 text-muted-foreground leading-relaxed list-decimal list-inside">
          <li>
            Sign in to StreamWizard with your Twitch account.
          </li>
          <li>
            Open{" "}
            <Link
              href="/dashboard/settings/account"
              rel="nofollow"
              className={LINK_CLASS}
            >
              Settings → Account
            </Link>
            .
          </li>
          <li>
            Click <span className="text-foreground font-medium">Delete my account</span>{" "}
            and confirm.
          </li>
        </ol>
        <p className="text-muted-foreground leading-relaxed mt-4">
          The deletion runs right away. You are signed out and land on a page
          that confirms your account is gone.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          2. Ask us to delete it
        </h2>
        <p className="text-muted-foreground leading-relaxed">
          Can&apos;t sign in any more? Email <ContactEmail /> from the email
          address on your account, or tell us your Twitch channel name so we
          can check it is yours. We delete the same data as the button above
          and confirm by email within 30 days.
        </p>
        <p className="text-muted-foreground leading-relaxed mt-4">
          No StreamWizard account, but you connected your Twitch and
          Discord account in a streamer&apos;s server? Undo that yourself
          on{" "}
          <Link href="/discord/link" rel="nofollow" className={LINK_CLASS}>
            the page where you made it
          </Link>
          . Use{" "}
          <span className="text-foreground font-medium">/privacy delete</span>{" "}
          in that server to delete how active you were there. Want your other
          data from such a server gone too? Email <ContactEmail /> with your
          Discord ID. We may ask you to show that the account is yours.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          3. What gets deleted
        </h2>
        <ul className={LIST_CLASS}>
          <li>
            Your account: Twitch user ID, display name, email address, profile
            picture URL and the encrypted Twitch tokens. We revoke the Twitch
            token first, so it stops working straight away.
          </li>
          <li>
            Everything you made in StreamWizard: clip folders, overlays and
            widget settings, chat commands, stream history and VODs.
          </li>
          <li>Files you uploaded to your media library.</li>
          <li>
            Your comments on our posts, and the comments you reported.
          </li>
          <li>
            Cloud OBS: your OBS instances, with their scene collections,
            settings, media files and the stream key saved in OBS, both on the
            server and in storage.
          </li>
          <li>IRL GPS readings, ingest keys and ingest session history.</li>
          <li>The diagnostics you sent from the StreamWizard Live app.</li>
          <li>
            Our Twitch EventSub subscriptions for your channel.
          </li>
          <li>
            If your Discord account is linked: the Verified Member role in our
            Discord server, your activity counts there (messages, reactions
            and voice time), your voice sessions, your member number and your
            voice channel settings, the images, form answers and feedback
            comment from your support tickets, and the text of your edited or
            deleted messages in our moderation log. Your messages in support tickets are
            anonymised.
          </li>
          <li>
            Your Discord servers with our bot: the bot takes back as many of the
            roles it gave as it can and leaves. We delete your settings, the
            tickets with their files, and everything else we saved about those
            servers.
          </li>
          <li>
            The connection you made between Twitch and Discord as a viewer. In
            the servers of other streamers, the bot takes back the roles you got
            for your Twitch account, for channel points or from a workflow.
          </li>
          <li>
            In the servers of other streamers, for the Discord account you
            linked and the one you connected as a viewer: the images, form
            answers and feedback comment from your tickets, your birthday, your
            remembered voice channel settings, a block on renaming channels, and your
            Discord ID with the invite links you used or made. Your messages in
            those tickets are anonymised.
          </li>
          <li>
            Your Discord ID with a server of another account that you added our
            bot to. The bot stops there until the owner of that server adds it
            again.
          </li>
        </ul>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          4. What stays, and for how long
        </h2>
        <ul className={LIST_CLASS}>
          <li>
            Backups: your data leaves our backups within 3 months, as old
            backups rotate out.
          </li>
          <li>
            Analytics (PostHog): data linked to your account is deleted 12
            months after your last activity. The account facts we copy from
            our database leave PostHog at the next daily sync. Anonymous,
            aggregated statistics that can&apos;t be tied to you may be kept
            for up to 7 years.
          </li>
          <li>Error reports (Sentry): deleted after 90 days.</li>
          <li>
            Cloud OBS: if a Cloud OBS server can&apos;t be reached when you
            delete your account, what it still holds of yours is removed
            within two days of it being back.
          </li>
          <li>Server logs: deleted after 30 days.</li>
          <li>
            Our admin log, with what our team did with your account: deleted
            after 1 year. Only your account&apos;s internal ID is in it, not
            your name or email address.
          </li>
          <li>
            Clips of your channel that another streamer saved in their own
            folders stay in those folders, no longer linked to your account.
          </li>
          <li>
            Replies from our team in support tickets stay. So do the replies of
            a streamer&apos;s team in the tickets of their own server.
          </li>
          <li>
            A role our bot still has to take off you in a streamer&apos;s
            server: your Discord ID is deleted 7 days after the role is off.
          </li>
          <li>
            If another streamer has our bot tell their server when you go live,
            the Twitch ID, public name and picture of your channel stay in their
            settings until they remove that alert.
          </li>
          <li>
            Workflows of other streamers that you set off, or that looked you
            up: your name and ID stay in their run history for the number of
            days that comes with their plan (7 days on the free plan).
          </li>
          <li>
            That somebody joined a streamer&apos;s server, when, and through
            which invite link stays, without who it was.
          </li>
        </ul>
        <p className="text-muted-foreground leading-relaxed mt-4">
          Want any of this gone sooner? Email <ContactEmail /> and we&apos;ll
          remove it by hand.
        </p>
      </section>

      <section>
        <h2 className="text-2xl font-semibold mt-10 mb-4">
          5. Remove StreamWizard from Twitch
        </h2>
        <p className="text-muted-foreground leading-relaxed">
          Deleting your account revokes our access token, but Twitch still
          lists StreamWizard as a connected app. To remove it, open{" "}
          <span className="text-foreground font-medium">
            Twitch Settings → Connections
          </span>{" "}
          and disconnect StreamWizard.
        </p>
        <p className="text-muted-foreground leading-relaxed mt-4">
          Disconnected StreamWizard there without deleting your account first?
          We email you and delete the account 7 days later. Sign in again
          before then to keep it.
        </p>
      </section>

      <LegalNotice variant="normal" />

      <div className="mt-16 pt-8 border-t border-border">
        <Link
          href="/privacy-policy"
          className="text-sm text-muted-foreground hover:text-foreground transition-colors underline underline-offset-4"
        >
          Read our Privacy Policy →
        </Link>
      </div>
    </>
  );
}
