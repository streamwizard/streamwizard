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
      "Add an SRT or SRTLA stream.",
      "Server: the SRT URL for one connection, or the SRTLA URL to bond.",
      "Stream ID: paste your stream key.",
      "Passphrase on? Paste it in the SRT passphrase field.",
    ],
  },
  {
    id: "moblin",
    name: "Moblin",
    steps: [
      "Add a stream.",
      "URL: the SRTLA URL with ?streamid= and your stream key at the end.",
      "Passphrase on? Add it where Moblin asks for an SRT passphrase.",
    ],
  },
  {
    id: "belabox",
    name: "BELABOX",
    steps: [
      "Pick a custom SRTLA receiver.",
      "Address and port: from the SRTLA URL (port 5000).",
      "SRT streamid: paste your stream key.",
      "Passphrase on? Check that your BELABOX version has a field for it.",
    ],
  },
];

/** Short per-app steps: which field gets the URL, the stream key and the passphrase. */
export function IngestAppGuide() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Set up your app</CardTitle>
        <CardDescription>Which field gets what.</CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="larix">
          <TabsList className="flex h-auto w-full flex-wrap">
            {APPS.map((a) => (
              <TabsTrigger key={a.id} value={a.id}>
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
