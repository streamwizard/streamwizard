export function WhyWeProcess() {
  return (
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
                roles, invite links, voice channels, workflows and activity
                numbers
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
  );
}
