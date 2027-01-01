import { SentryData } from "../sentry";

export function AnalyticsData() {
  return (
    <>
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
        setup email only mentions what you haven&apos;t done yet) and your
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
    </>
  );
}

export function EmailsWeSend() {
  return (
    <>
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
    </>
  );
}

export function ErrorData() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">
        Error &amp; Performance Data
      </h3>
      <SentryData />
    </>
  );
}

export function ServerLogs() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">Server Logs</h3>
      <p className="text-muted-foreground leading-relaxed">
        Our servers automatically log IP addresses, request timestamps, HTTP
        methods, and response status codes. These logs are used for security
        monitoring and are not shared with third parties.
      </p>
    </>
  );
}
