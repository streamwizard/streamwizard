import Link from "next/link";

export function GenZGpsLocation() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">ur GPS (IRL) 📍</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        open a GPS overlay on ur phone and allow location, and ur phone
        sends us where it is: latitude, longitude, altitude, speed, heading,
        GPS accuracy and the time. no GPS overlay open or no permission =
        nothing. we pass it straight to ur own overlays so the IRL widgets
        work. we only save it while ur live on Twitch, tagged with ur
        account ID and that stream, about once a second while u move and
        once every 10 seconds while u stand still. before u go live or after
        u end the stream? ur overlays still get it, we save nothing. we use
        the saved track to fix and improve the GPS widgets (like the distance
        counter). it&apos;s in ur data download too.
      </p>
      <p className="text-muted-foreground leading-relaxed mb-4">
        the Walking stats template can show ur town and the weather. for
        that, the browser running ur overlay sends ur coordinates (rounded
        to a few metres) straight to{" "}
        <Link
          href="https://osmfoundation.org/wiki/Privacy_Policy"
          target="_blank"
          rel="noopener noreferrer"
          className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
        >
          OpenStreetMap Nominatim ↗
        </Link>{" "}
        (place name) and{" "}
        <Link
          href="https://open-meteo.com/en/terms"
          target="_blank"
          rel="noopener noreferrer"
          className="text-foreground underline underline-offset-4 hover:text-muted-foreground transition-colors"
        >
          Open-Meteo ↗
        </Link>{" "}
        (weather). they&apos;re their own thing, not us: they see that
        browser&apos;s IP too, and their privacy policies apply. turn off
        the location or weather field in the widget settings and those
        requests stop. custom widgets u add can do the same.
      </p>
    </>
  );
}

export function GenZIrlStreams() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">IRL streams</h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        sending an IRL stream to our servers? we save when it started +
        ended, the protocol, the IP it came from, and how the connection was
        doing (bitrate, packet loss). it&apos;s so streams stay stable and we
        can help when one drops.
      </p>
    </>
  );
}

export function GenZPhoneDiagnostics() {
  return (
    <>
      <h3 className="text-lg font-medium mb-2">
        diagnostics from the phone app 🩺
      </h3>
      <p className="text-muted-foreground leading-relaxed mb-4">
        something broke in the StreamWizard Live app? u can send us
        diagnostics from ur phone. those only go out when u tap Send, and u
        pick what goes in: app version, phone model + Android version, what
        the app logged, crash reports + why the app stopped, ur app
        settings, how the phone was doing (battery, heat, free storage), ur
        carriers + if wifi or a VPN was on, and a note from u. location
        stays out unless u add it to that one report: then we also get cell
        ids and sometimes the GPS route of a test stream, so yeah, where u
        were. our team reads it next to what our servers saved about ur
        streams at that time, to find out what went wrong. we log who on our
        team opened it. not the same as the crash reports the app sends by
        itself: those are under &quot;when things go wrong&quot;.
      </p>
    </>
  );
}
