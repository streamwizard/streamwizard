const STEPS = [
  { title: "Make a value", text: "A number, a text, or yes or no." },
  { title: "Let a workflow change it", text: "Like adding 1 when someone types a command." },
  { title: "Show it", text: "Put it in a chat message or on your overlay." },
];

/** What a saved value is for, in three steps. */
export function HowItWorks() {
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">How it works</h2>
      <ol className="space-y-4">
        {STEPS.map(({ title, text }, index) => (
          <li key={title} className="flex items-start gap-3">
            <span className="bg-foreground/10 flex size-6 shrink-0 items-center justify-center rounded-full text-sm font-medium tabular-nums" aria-hidden>
              {index + 1}
            </span>
            <div>
              <p className="text-sm font-medium">{title}</p>
              <p className="text-muted-foreground text-sm">{text}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
