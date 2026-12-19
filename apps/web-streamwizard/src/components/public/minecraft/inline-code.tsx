import { codeParts } from "@/lib/minecraft/inline-code";
import { cn } from "@/lib/utils";

// Text where `backticks` mark code, as the challenge READMEs write it. Built
// from parts, so no HTML from the CMS ever reaches the page.

export const INLINE_CODE = "rounded-xs bg-white/[0.07] px-1.5 py-0.5 font-mono text-[0.9em] text-foreground";

export function InlineCode({ text, codeClassName }: { text: string; codeClassName?: string }) {
  return (
    <>
      {codeParts(text).map((part, index) =>
        part.code ? (
          <code key={index} className={cn(INLINE_CODE, codeClassName)}>
            {part.text}
          </code>
        ) : (
          part.text
        ),
      )}
    </>
  );
}
