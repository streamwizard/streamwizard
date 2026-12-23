"use client";

import { Code } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@repo/ui";
import type { PendingEntry } from "@/types/widget-library";

type SubmissionSourceDialogProps = { entry: PendingEntry };

/** The stored snapshot as text: the code an approval publishes, not only how it looks in the preview. */
export function SubmissionSourceDialog({ entry }: SubmissionSourceDialogProps) {
  const { source } = entry;
  const parts = [
    { id: "js", label: "JavaScript", text: source.js },
    { id: "html", label: "HTML", text: source.html },
    { id: "css", label: "CSS", text: source.extra_css },
    { id: "fields", label: "Settings", text: JSON.stringify(source.fields ?? {}, null, 2) },
  ];

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" className="h-11 w-full md:h-9">
          <Code aria-hidden />
          View code
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">Code of &quot;{entry.title}&quot;</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            This is what approving puts in the library. It installs as &quot;{source.name || entry.title}&quot;.
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="js" className="min-w-0">
          <TabsList>
            {parts.map((part) => (
              <TabsTrigger key={part.id} value={part.id}>
                {part.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {parts.map((part) => (
            <TabsContent key={part.id} value={part.id}>
              {part.text ? (
                <pre className="max-h-[60vh] overflow-auto rounded-md bg-muted p-3 font-mono text-xs break-words whitespace-pre-wrap">
                  {part.text}
                </pre>
              ) : (
                <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">Nothing here. This part is empty.</p>
              )}
            </TabsContent>
          ))}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
