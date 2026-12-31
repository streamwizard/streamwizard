/** Limits as numbers people can read in one look: "5 workflows", "7 days of history". */
export function FactGrid({ facts, note }: { facts: readonly { value: string; label: string }[]; note?: string }) {
  return (
    <div className="mx-auto max-w-4xl">
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.08] lg:grid-cols-4">
        {facts.map(({ value, label }) => (
          <div key={label} className="flex flex-col-reverse justify-end bg-background p-5 sm:p-6">
            <dt className="mt-1 text-sm text-muted-foreground">{label}</dt>
            <dd className="text-3xl font-bold tracking-tight tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {note && <p className="mx-auto mt-5 max-w-2xl text-center text-sm text-muted-foreground">{note}</p>}
    </div>
  );
}
