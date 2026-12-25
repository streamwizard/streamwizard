import { kmsSigningKey } from "./kms-env";

/** This process's key in Infisical KMS, or null. Read on first use, not at import. */
export const readKmsSigningKey = () => kmsSigningKey(process.env);
