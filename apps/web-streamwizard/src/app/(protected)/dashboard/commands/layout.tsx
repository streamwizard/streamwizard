import type { ReactNode } from "react";
import { CommandsTabs } from "@/components/layout/commands-tabs";

export default function CommandsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <CommandsTabs />
      {children}
    </div>
  );
}
