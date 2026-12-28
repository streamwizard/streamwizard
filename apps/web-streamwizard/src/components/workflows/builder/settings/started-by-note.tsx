"use client";

import { Button } from "@repo/ui";
import { MessageSquareText } from "lucide-react";
import Link from "next/link";
import { useBuilderOptions } from "../builder-options";

/** Which commands start this workflow, on the trigger "Someone uses my command". They are made on the Commands page. */
export function StartedByNote() {
  const { workflowId, names } = useBuilderOptions().startedBy;
  const isStarted = names.length > 0;
  return (
    <div className="space-y-3 rounded-lg border p-3 text-sm">
      <p className="[overflow-wrap:anywhere]">
        {isStarted ? `Starts with ${names.map((name) => `!${name}`).join(", ")}. Who can use it and the cooldown are set in the command.` : "No command starts this workflow yet."}
      </p>
      <Button asChild variant="outline" className="h-11 w-full md:h-9">
        <Link href={isStarted ? "/dashboard/commands" : `/dashboard/commands?workflow=${workflowId}`}>
          <MessageSquareText aria-hidden /> {isStarted ? "Go to Commands" : "Make a command"}
        </Link>
      </Button>
    </div>
  );
}
