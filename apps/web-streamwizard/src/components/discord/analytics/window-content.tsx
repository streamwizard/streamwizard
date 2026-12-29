import type { ComponentProps } from "react";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@repo/ui";

interface WindowContentProps extends Omit<ComponentProps<typeof DialogContent>, "title"> {
  title: React.ReactNode;
  description: string;
}

/** A window about the numbers. On a phone it is the whole screen. */
export function WindowContent({ title, description, children, ...props }: WindowContentProps) {
  return (
    <DialogContent className="max-sm:h-dvh max-sm:max-w-none max-sm:content-start max-sm:rounded-none" {...props}>
      <DialogHeader>
        <DialogTitle data-record="true">{title}</DialogTitle>
        <DialogDescription data-record="true">{description}</DialogDescription>
      </DialogHeader>
      {children}
    </DialogContent>
  );
}
