import { supabase } from "@repo/supabase";
import { reencryptSecrets } from "@/modules/secrets/reencrypt";

// Run with rest-api's Doppler config, which holds the keyring:
//   doppler run --config <config> -- bun run reencrypt-secrets [--apply]
// Without --apply it only reports what it would change. Prints counts and row
// ids, never secret values.

const dryRun = !process.argv.includes("--apply");
const report = await reencryptSecrets(supabase, { dryRun });

console.log(`[reencrypt] ${dryRun ? "dry run, nothing written" : "applied"}`);
for (const [column, counts] of Object.entries(report.keyIdsBefore)) {
  console.log(`[reencrypt] ${column}: ${JSON.stringify(counts)}`);
}
console.log(`[reencrypt] re-encrypted ${report.reencrypted}, skipped ${report.skipped}`);
console.log(`[reencrypt] plaintext output keys encrypted ${report.plaintextOutputKeysEncrypted}`);
for (const f of report.failed) console.warn(`[reencrypt] cannot decrypt ${f.column} ${f.id} (key ${f.keyId})`);
process.exit(report.failed.length > 0 ? 1 : 0);
