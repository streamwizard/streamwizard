// Live diagnostics bundles (SWIRL-497/498): one copy for the rest-api upload
// and the web-admin view.

/** A file name in a bundle: lowercase, no path, gzip text. */
export const DIAGNOSTICS_FILE_NAME = /^[a-z0-9][a-z0-9._-]{0,80}\.(txt|jsonl)\.gz$/;
