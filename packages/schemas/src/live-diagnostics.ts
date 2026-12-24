// The diagnostics bundles of the StreamWizard Live app, for the upload
// (rest-api) and the pages staff read them on (web-admin). The contract is in
// docs/live/dev/diagnostics-upload-contract.md.

/** A bundle's reference id: SWD- and 8 characters of Crockford base32 (no I, L, O or U). */
export const DIAGNOSTICS_REF = /^SWD-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

/** A file name in a bundle: lowercase, no path, gzip text. */
export const DIAGNOSTICS_FILE_NAME = /^[a-z0-9][a-z0-9._-]{0,80}\.(txt|jsonl)\.gz$/;
