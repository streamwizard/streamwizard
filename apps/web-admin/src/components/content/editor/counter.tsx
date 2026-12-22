/** "123/300" under a text field, amber once it is nearly full. */
export function Counter({ value, max }: { value: string; max: number }) {
  return (
    <span className={value.length > max * 0.9 ? "text-amber-600 dark:text-amber-400" : undefined}>
      {value.length}/{max}
    </span>
  );
}
