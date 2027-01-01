import { GenZSentryData } from "../sentry";

export function GenZAnalyticsData() {
  return (
    <>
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
        what&apos;s left) (+ ur yes/no on marketing email),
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
    </>
  );
}

export function GenZEmailsWeSend() {
  return (
    <>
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
    </>
  );
}

export function GenZErrorData() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">when things go wrong 💀</h3>
      <GenZSentryData />
    </>
  );
}

export function GenZServerLogs() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">server logs</h3>
      <p className="text-muted-foreground leading-relaxed">
        our servers log IP addresses, request timestamps, HTTP methods, and
        status codes. purely for security. not shared. not sold. not vibed
        with by randos.
      </p>
    </>
  );
}
