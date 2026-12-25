import { createKmsSigner } from "../src/kms";
import { kmsSigningKey } from "../src/kms-env";

// Prints this app's entry for SERVICE_PUBLIC_KEYS. Not secret. Needs the app's
// KMS settings in the env.

const key = kmsSigningKey(process.env);
if (!key) {
  console.error("KMS_KEY_ID is not set");
  process.exit(1);
}
console.log(`${key.service}.${await createKmsSigner(key).publicKey()}`);
