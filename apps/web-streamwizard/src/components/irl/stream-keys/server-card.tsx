import { ServerOff } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Label,
} from "@repo/ui";
import { CopyField } from "./copy-field";
import { Disclosure } from "./disclosure";

/** SRT first (one connection), then SRTLA (bonded). The same for every key. */
function ingestUrls(host: string) {
  return [
    {
      id: "srt-url",
      label: "SRT URL",
      hint: "One connection. For Larix and IRL Pro.",
      value: `srt://${host}:8888`,
    },
    {
      id: "srtla-url",
      label: "SRTLA URL",
      hint: "Bonded: many connections at once. For IRL Pro, BELABOX, Moblin and IRLToolkit.",
      value: `srtla://${host}:5000`,
    },
  ];
}

/** Where to stream to, or that no server is set up yet. */
export function ServerCard({ ingestHost }: { ingestHost: string | null }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Server URL</CardTitle>
        <CardDescription>The same for every key. Use the one your app supports.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {!ingestHost ? (
          <Alert role="note">
            <ServerOff aria-hidden />
            <AlertTitle className="line-clamp-none">Stream server not set up yet</AlertTitle>
            <AlertDescription>The URLs show up here when the server is ready.</AlertDescription>
          </Alert>
        ) : (
          <>
            {ingestUrls(ingestHost).map(({ id, label, hint, value }) => (
              <div key={id} className="space-y-2">
                <Label htmlFor={id}>{label}</Label>
                <CopyField id={id} what={label} value={value} describedBy={`${id}-hint`} />
                <p id={`${id}-hint`} className="text-muted-foreground text-sm">
                  {hint}
                </p>
              </div>
            ))}
            <Disclosure question="App has only one field?">
              <p>Put the stream key in the URL:</p>
              <p className="font-mono break-all">srt://{ingestHost}:8888?streamid=&lt;stream key&gt;</p>
            </Disclosure>
          </>
        )}
      </CardContent>
    </Card>
  );
}
