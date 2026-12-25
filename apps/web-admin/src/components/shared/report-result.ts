import { toast } from "sonner";
import type { ResultWithWarnings } from "@/types/users";

/** Toasts the outcome of an action. Failed side steps show as one warning. False when the action itself failed. */
export function reportResult(result: ResultWithWarnings, done: string): boolean {
  if (result.error) {
    toast.error(result.error, { description: result.warnings.join(" ") || undefined });
    return false;
  }
  if (result.warnings.length) toast.warning(done, { description: result.warnings.join(" ") });
  else toast.success(done);
  return true;
}
