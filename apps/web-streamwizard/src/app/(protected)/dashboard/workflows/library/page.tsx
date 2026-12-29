import { redirect } from "next/navigation";

/** The library is a window on the overview now. This keeps old links working. */
export default function WorkflowLibraryPage() {
  redirect("/dashboard/workflows?library");
}
