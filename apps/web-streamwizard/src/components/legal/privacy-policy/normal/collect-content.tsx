export function AccountData() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">
        Account &amp; Authentication Data
      </h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        When you sign in via Twitch OAuth we receive and store your Twitch
        user ID, display name, email address, profile picture URL, and OAuth
        access and refresh tokens (stored encrypted). We request only the
        Twitch scopes required to deliver the service.
      </p>
    </>
  );
}

export function AppContent() {
  return (
    <>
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
    </>
  );
}

export function PublicClips() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">Clips On Our Public Pages</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        Our home, clips and overlays pages show popular clips of streamers
        who use StreamWizard. If one of yours is among them, visitors see
        the clip with its title, view count, your channel name and the name
        of whoever made the clip. To keep yours off these pages, turn off
        &quot;Show my clips on streamwizard.org&quot; in Settings →
        Preferences.
      </p>
    </>
  );
}

export function SharedWorkflows() {
  return (
    <>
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
    </>
  );
}

export function WorkflowHistory() {
  return (
    <>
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
    </>
  );
}

export function Comments() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">Comments</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        If you comment on a post, we store your text, the time and your
        account. Once it is approved, everyone can read it with your Twitch
        name. We also store which comments you reported, how often you
        posted recently, whether your comments need approval first, and
        whether you were blocked from commenting.
      </p>
    </>
  );
}
