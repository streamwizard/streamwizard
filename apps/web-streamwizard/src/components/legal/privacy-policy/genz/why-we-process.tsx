export function GenZWhyWeProcess() {
  return (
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
            <tr>
              <td className="py-2 pr-4">
                counting how active ppl are in our own Discord
              </td>
              <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
            </tr>
            <tr>
              <td className="py-2 pr-4">
                running our bot in a Discord server, for the streamer who
                added it
              </td>
              <td className="py-2">contract performance (Art. 6(1)(b))</td>
            </tr>
            <tr>
              <td className="py-2 pr-4">
                running our bot for the ppl in that server: tickets, roles,
                invite links, voice channels, workflows and activity numbers
              </td>
              <td className="py-2">legitimate interest (Art. 6(1)(f))</td>
            </tr>
            <tr>
              <td className="py-2 pr-4">
                connecting ur Twitch and Discord as a viewer, and asking
                Twitch what u are in a streamer&apos;s channel
              </td>
              <td className="py-2">consent (Art. 6(1)(a))</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
