/**
 * A database error reduced to its code. PostgREST repeats the values of a
 * refused row in `message` and `details`, so a write of secrets, token hashes
 * or IP addresses throws this instead of the error itself.
 */
export function codeOnlyError(error: { code: string }): Error & { code: string } {
  return Object.assign(new Error(`Database error ${error.code}`), { code: error.code });
}
