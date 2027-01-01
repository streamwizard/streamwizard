import Link from "next/link";

export function GpsLocation() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">IRL GPS Location</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        If you open a GPS overlay on your phone and allow location access,
        your phone&apos;s browser sends its position to our servers:
        latitude, longitude, altitude, speed, heading, GPS accuracy and the
        time of each reading. Nothing is read unless a GPS overlay is open
        and you have allowed it. We pass each reading straight on to your own
        overlays so the IRL widgets can show it. We only store readings while
        you are live on Twitch: each one is saved with your account ID and
        the stream it belongs to, up to about one per second while you move
        and one every 10 seconds while you stand still. Readings from before
        you go live or after your stream ends reach your overlays but are
        never saved. We use the stored track to fix and improve the GPS
        widgets, such as the distance counter. Your stored readings are
        included when you download your data.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        The Walking stats overlay template can show your town and the
        weather. To do that, the browser running your overlay sends your
        coordinates (rounded to a few metres) directly to{" "}
        <Link
          href="https://osmfoundation.org/wiki/Privacy_Policy"
          target="_blank"
          rel="noopener noreferrer"
          className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
        >
          OpenStreetMap Nominatim ↗
        </Link>{" "}
        for the place name and to{" "}
        <Link
          href="https://open-meteo.com/en/terms"
          target="_blank"
          rel="noopener noreferrer"
          className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
        >
          Open-Meteo ↗
        </Link>{" "}
        for the weather. These are independent services, not our
        processors: they also see that browser&apos;s IP address, and their
        own privacy policies apply. Turn off the location or weather field in
        the widget&apos;s settings and those requests stop. Custom widgets
        you add to an overlay can make the same requests.
      </p>
    </>
  );
}

export function IrlStreams() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">IRL Streams</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        If you send an IRL stream to our servers, we store when it started
        and ended, the protocol, the IP address it came from, and
        measurements of the connection such as bitrate and packet loss. We
        use this to keep streams stable and to help you when one drops.
      </p>
    </>
  );
}

export function PhoneDiagnostics() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">
        Diagnostics From the Phone App
      </h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        If something goes wrong in the StreamWizard Live app, you can send us
        diagnostics from your phone. They are only sent when you tap Send, and
        you choose which parts go along: the app version, phone model and
        Android version, what the app logged, crash reports and why the app
        stopped, your app settings, the state of the phone (such as battery,
        heat and free storage), your mobile carriers and whether Wi-Fi or a
        VPN was on, and a note you write. Location is left out unless you
        add it to that one report: then we also get mobile cell ids and
        sometimes the GPS route of a test stream, which show where you were.
        Our team reads this next to what our servers stored about your
        streams at that time, to find out what went wrong. We keep a log of
        who on our team opened it. This is separate from the crash reports
        the app sends by itself: see Error &amp; Performance Data.
      </p>
    </>
  );
}
