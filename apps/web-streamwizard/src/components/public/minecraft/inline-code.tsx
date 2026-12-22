import { inlineTextParts } from "@repo/cms";
import { cn } from "@/lib/utils";
import { TEXT_LINK } from "./styles";

// Text typed into a challenge block or a README table: `code`, [label](link)
// and {version} (inlineTextParts in @repo/cms). Built from parts, so no HTML
// from the CMS ever reaches the page; links were checked by sanitizeHref.

export const INLINE_CODE = "rounded-xs bg-foreground/[0.07] px-1.5 py-0.5 font-mono text-[0.9em] text-foreground";

export function InlineCode({
  text,
  codeClassName,
  vars,
}: {
  text: string;
  codeClassName?: string;
  /** Fills {name} placeholders, e.g. { version: "26.4.1" }. */
  vars?: Record<string, string>;
}) {
  return (
    <>
      {inlineTextParts(text, vars).map((part, index) => {
        if (part.code) {
          return (
            <code key={index} className={cn(INLINE_CODE, codeClassName)}>
              {part.text}
            </code>
          );
        }
        if (part.href) {
          const external = /^https?:\/\//.test(part.href);
          return (
            <a
              key={index}
              href={part.href}
              className={TEXT_LINK}
              {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
            >
              {part.text}
            </a>
          );
        }
        return part.text;
      })}
    </>
  );
}
