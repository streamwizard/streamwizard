export function GenZAccountData() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">ur account stuff</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        when u log in via Twitch we get ur Twitch ID, display name, email, pfp
        URL, and OAuth tokens (encrypted, we&apos;re not animals). we only ask for
        the scopes we actually need. no weird scope grabs.
      </p>
    </>
  );
}

export function GenZAppContent() {
  return (
    <>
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
    </>
  );
}

export function GenZPublicClips() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">ur clips on our site 🎬</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        our home, clips and overlays pages show popular clips from streamers
        who use StreamWizard. if one of urs is in there, people see the clip,
        its title and views, ur channel name and who clipped it. not into
        that? turn off &quot;Show my clips on streamwizard.org&quot; in
        Settings → Preferences and they&apos;re out.
      </p>
    </>
  );
}

export function GenZSharedWorkflows() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">workflows u share 📚</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        share a workflow in the public library and everyone can see its name,
        ur description, and every step with its settings and texts. ur Twitch
        name only shows if u switch that on. our team checks each one first
        and can see who sent it. take it out whenever u want. it also goes
        when u delete the workflow or ur account. copies other streamers
        already made are theirs and stay.
      </p>
    </>
  );
}

export function GenZWorkflowHistory() {
  return (
    <>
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
    </>
  );
}

export function GenZComments() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">ur comments 💬</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        comment on a post and we store the text, the time and ur account.
        once we approve it, everyone can read it with ur Twitch name on it.
        we also keep which comments u reported, how often u posted lately,
        if ur comments need approval first, and if u got blocked from
        commenting.
      </p>
    </>
  );
}
