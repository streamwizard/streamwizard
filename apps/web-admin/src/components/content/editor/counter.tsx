/** "123/300" under a text field, amber once it is nearly full. Over the limit it still saves, so it says what to do. */
export function Counter({ value, max }: { value: string; max: number }) {
  if (value.length > max)
    return (
      <span className="text-destructive">
        {value.length} of {max} characters. Shorten it before you publish.
      </span>
    );
  return (
    <span className={value.length > max * 0.9 ? "text-amber-600 dark:text-amber-400" : undefined}>
      {value.length}/{max}
    </span>
  );
}

/** The same message for a field without a counter: shows only once it is too long. */
export function TooLong({ id, value, max }: { id: string; value: string; max: number }) {
  if (value.length <= max) return null;
  return (
    <p id={`${id}-error`} className="text-xs">
      <Counter value={value} max={max} />
    </p>
  );
}
