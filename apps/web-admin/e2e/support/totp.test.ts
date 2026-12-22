import { expect, test } from "bun:test";
import { totpCode } from "./totp";

// The SHA-1 examples of RFC 6238, appendix B. Its codes have eight digits, an app shows the last six.
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // gitleaks:allow

test.each([
  [59, "287082"],
  [1111111109, "081804"],
  [1234567890, "005924"],
  [20000000000, "353130"],
])("the code at %d", (seconds, code) => {
  expect(totpCode(SECRET, seconds * 1000)).toBe(code);
});
