// What a streamer's workflows save about a member of their Discord server, for
// both versions of the privacy policy. Keep it the same as DiscordMemberSchema and
// the Discord triggers in @repo/workflows.

export function DiscordWorkflowsItem() {
  return (
    <li>
      <span className="font-medium text-foreground">Workflows.</span>{" "}
      If the streamer made a workflow for it, we save it when you use a
      command, press a button, join or leave the server, agree to its
      rules, boost it, get or lose a role, join or leave a voice channel,
      or connect your Twitch account. That includes your Discord name and
      ID, your roles, when you joined the server, when you made your
      Discord account, if you boost the server, and what you typed with a
      command. See &quot;Workflow Run History&quot; above.
    </li>
  );
}

export function GenZDiscordWorkflowsItem() {
  return (
    <li>
      <span className="font-medium text-foreground">workflows.</span>{" "}
      if the streamer made a workflow for it, we save it when u use a
      command, press a button, join or leave, agree to the rules, boost,
      get or lose a role, join or leave a voice channel, or connect ur
      Twitch. that includes ur Discord name and ID, ur roles, when u
      joined, when u made ur Discord account, if u boost the server, and
      what u typed with a command. more in &quot;what workflows did&quot;
      above.
    </li>
  );
}
