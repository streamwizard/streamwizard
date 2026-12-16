import { decryptToken, encryptToken, needsReencryption, tokenKeyId } from "@repo/supabase/crypto";
import {
  ENCRYPTED_COLUMNS,
  encryptPlaintextOutputKey,
  listEncryptedValues,
  listPlaintextOutputKeys,
  replaceEncryptedValue,
} from "@repo/supabase/queries/secrets/encrypted-columns";
import type { supabase } from "@repo/supabase";

/**
 * Moves every stored secret onto the current token key, and encrypts the
 * output keys still stored as plaintext. Run after TOKEN_ENCRYPTION_KEY_ID
 * changes (and once after 20261216210000); when a run reports nothing left on
 * an old key id, that key can be removed from every app.
 *
 * Safe to re-run and to run while the apps write: each row is only replaced
 * if it still holds the value that was read.
 */

const PAGE_SIZE = 200;

export interface ReencryptReport {
  /** `<table>.<column>` → rows per key id seen before the run. */
  keyIdsBefore: Record<string, Record<string, number>>;
  reencrypted: number;
  /** Changed by someone else between read and write; already on a current key. */
  skipped: number;
  /** Rows whose key isn't configured or that fail to decrypt. Ids only, never values. */
  failed: { column: string; id: string; keyId: string }[];
  plaintextOutputKeysEncrypted: number;
}

export async function reencryptSecrets(
  client: typeof supabase,
  { dryRun }: { dryRun: boolean },
): Promise<ReencryptReport> {
  const report: ReencryptReport = {
    keyIdsBefore: {},
    reencrypted: 0,
    skipped: 0,
    failed: [],
    plaintextOutputKeysEncrypted: 0,
  };

  for (const column of ENCRYPTED_COLUMNS) {
    const name = `${column.table}.${column.prefix}`;
    const counts: Record<string, number> = {};
    report.keyIdsBefore[name] = counts;
    let afterId: string | null = null;

    for (;;) {
      const page = await listEncryptedValues(client, column, afterId, PAGE_SIZE);
      for (const row of page) {
        const keyId = tokenKeyId(row.ciphertext);
        counts[keyId] = (counts[keyId] ?? 0) + 1;
        if (!needsReencryption(row.ciphertext)) continue;

        let plaintext: string;
        try {
          plaintext = decryptToken(row.ciphertext, row.iv, row.tag);
        } catch {
          report.failed.push({ column: name, id: row.id, keyId });
          continue;
        }
        if (dryRun) {
          report.reencrypted++;
          continue;
        }
        const changed = await replaceEncryptedValue(client, column, row.id, row.ciphertext, encryptToken(plaintext));
        if (changed) report.reencrypted++;
        else report.skipped++;
      }
      if (page.length < PAGE_SIZE) break;
      afterId = page[page.length - 1]!.id;
    }
  }

  let afterId: string | null = null;
  for (;;) {
    const page = await listPlaintextOutputKeys(client, afterId, PAGE_SIZE);
    for (const row of page) {
      if (dryRun || (await encryptPlaintextOutputKey(client, row.id, row.output_key, encryptToken(row.output_key)))) {
        report.plaintextOutputKeysEncrypted++;
      } else {
        report.skipped++;
      }
    }
    if (page.length < PAGE_SIZE) break;
    afterId = page[page.length - 1]!.id;
  }

  return report;
}
