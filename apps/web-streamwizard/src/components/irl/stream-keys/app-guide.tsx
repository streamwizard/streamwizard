"use client";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@repo/ui";

function Steps({ steps }: { steps: string[] }) {
  return (
    <ol className="text-muted-foreground mt-4 list-decimal space-y-2 pl-5 text-sm marker:text-foreground">
      {steps.map((s) => (
        <li key={s}>{s}</li>
      ))}
    </ol>
  );
}

// Field names are only named where we know them; otherwise the step stays generic.
const APPS: { id: string; name: string; steps: string[] }[] = [
  {
    id: "larix",
    name: "Larix",
    steps: [
      "Add a new connection.",
      "URL: paste the SRT URL.",
      "streamid: paste your stream key.",
      "Passphrase on? Paste it in the passphrase field.",
    ],
  },
  {
    id: "irlpro",
    name: "IRL Pro",
    steps: [
      "Tap the gear, then Connections, then New connection.",
      "URL: the SRT URL, or the SRTLA URL to bond.",
      "streamid: paste your stream key.",
      "Passphrase on? Paste it in the passphrase field. No such field with an SRTLA URL? Then leave the passphrase off for this key.",
    ],
  },
  {
    id: "moblin",
    name: "Moblin",
    steps: [
      "Add a stream.",
      "URL: the SRTLA URL with ?streamid= and your stream key at the end.",
      "Passphrase on? Put it in Moblin's SRT passphrase setting if your version has one. If not, leave the passphrase off for this key.",
    ],
  },
  {
    id: "belabox",
    name: "BELABOX",
    steps: [
      "Pick a custom SRTLA receiver.",
      "Address and port: from the SRTLA URL (port 5000).",
      "SRT streamid: paste your stream key.",
      "BELABOX may not support a passphrase. If yours has no passphrase setting, leave it off for this key.",
    ],
  },
];

/** Short per-app steps: which field gets the URL, the stream key and the passphrase. */
export function AppGuide() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Set up your app</CardTitle>
        <CardDescription>Which field gets what.</CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="larix">
          <TabsList className="flex w-full flex-wrap group-data-[orientation=horizontal]/tabs:h-auto">
            {APPS.map((a) => (
              <TabsTrigger key={a.id} value={a.id} className="text-muted-foreground h-10 md:h-8">
                {a.name}
              </TabsTrigger>
            ))}
          </TabsList>
          {APPS.map((a) => (
            <TabsContent key={a.id} value={a.id}>
              <Steps steps={a.steps} />
            </TabsContent>
          ))}
        </Tabs>
      </CardContent>
    </Card>
  );
}
