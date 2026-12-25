import { toast } from "sonner";

/** Puts a link on the clipboard, or says what to do when the browser doesn't let us. */
export async function copyInvite(url: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(url);
    toast.success("Link copied");
  } catch {
    toast.error(`Your browser didn't let us copy. Copy it by hand: ${url}`, { duration: 20_000 });
  }
}
