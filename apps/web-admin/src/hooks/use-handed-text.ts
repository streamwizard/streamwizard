import { useState } from "react";

interface HandedText {
  /** What the field shows. */
  text: string;
  setText: (text: string) => void;
  /** Gives a value to the owner. It can say it differently than the field, or not be given at all. */
  hand: (value: string) => void;
}

/**
 * The text of a field whose owner gives a new value back late. A block's attrs
 * reach its view a microtask after updateAttributes: a field bound straight to
 * them gets its old text back first, and the caret jumps to the end. So the
 * field shows what is typed, and takes `value` only when it changed outside
 * the field (undo, an import).
 */
export function useHandedText(value: string, onValueChange: (value: string) => void): HandedText {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  /** On its way: `value` doesn't have it yet. */
  const [handed, setHanded] = useState<string | null>(null);
  if (value !== seen) {
    setSeen(value);
    setHanded(null);
    if (value !== handed) setText(value);
  }
  return {
    text,
    setText,
    hand: (next) => {
      setHanded(next);
      onValueChange(next);
    },
  };
}
