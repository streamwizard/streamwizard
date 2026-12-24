import { supabase } from "@repo/supabase";
import { insertLiveDiagnostics } from "@repo/supabase/queries/live/diagnostics";
import { removeLiveDiagnosticsFiles, uploadLiveDiagnosticsFile } from "@repo/supabase/queries/live/diagnostics-files";
import { getLiveDiagnosticsSecrets } from "@repo/supabase/queries/live/diagnostics-secrets";
import { createDiagnosticsIntake } from "@/modules/live-diagnostics/submit";
import { accountHasLiveAccess } from "@/modules/live-sessions/access";

/** The one that runs, with the database and its storage. */
export const diagnosticsIntake = createDiagnosticsIntake({
  hasLiveAccess: accountHasLiveAccess,
  getSecrets: (userId) => getLiveDiagnosticsSecrets(supabase, userId, new Date()),
  upload: (path, body) => uploadLiveDiagnosticsFile(supabase, path, body),
  remove: (paths) => removeLiveDiagnosticsFiles(supabase, paths),
  insert: (row) => insertLiveDiagnostics(supabase, row),
});
