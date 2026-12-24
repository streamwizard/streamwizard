/** In place of one part of the stream page whose data couldn't be read. */
export function SectionFailed({ name }: { name: string }) {
  return (
    <div role="alert" className="flex min-h-[120px] flex-col items-center justify-center gap-1 rounded-2xl border border-dashed text-center">
      <p className="text-sm font-medium">{name} didn&apos;t load</p>
      <p className="text-muted-foreground text-xs">That&apos;s on us. Refresh the page to try again.</p>
    </div>
  );
}
