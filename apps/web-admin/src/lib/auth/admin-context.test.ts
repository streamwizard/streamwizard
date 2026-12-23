import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { ActionError } from "@/lib/actions/action-error";

// The admin gate for server actions: the service-role client is only made for
// a caller assertAdmin() accepts, whichever form of refusal the action uses.

const assertAdminModule = await import("@/lib/auth/assert-admin");
const supabaseAdminModule = await import("@repo/supabase/next/admin");
const { requireAdmin, requireAdminContext, tryAdminContext } = await import("./admin-context");

type AdminClient = ReturnType<typeof supabaseAdminModule.createAdminClient>;
const client = { serviceRole: true } as unknown as AdminClient;

const assertAdmin = spyOn(assertAdminModule, "assertAdmin");
const createAdminClient = spyOn(supabaseAdminModule, "createAdminClient");

beforeEach(() => {
  createAdminClient.mockReset().mockReturnValue(client);
});

afterEach(() => {
  assertAdmin.mockReset();
});

afterAll(() => {
  mock.restore();
});

describe("an admin", () => {
  beforeEach(() => {
    assertAdmin.mockResolvedValue("admin-1");
  });

  test("gets their user id and a service-role client", async () => {
    expect(await requireAdmin()).toBe("admin-1");
    expect(await requireAdminContext()).toEqual({ userId: "admin-1", adminClient: client });
    expect(await tryAdminContext()).toEqual({ userId: "admin-1", adminClient: client });
  });
});

describe("a caller who isn't an admin", () => {
  beforeEach(() => {
    assertAdmin.mockRejectedValue(new Error("Verification required"));
  });

  test("requireAdmin and requireAdminContext throw the refusal as an ActionError", async () => {
    for (const gate of [requireAdmin, requireAdminContext]) {
      const refusal = await gate().catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(ActionError);
      expect(refusal).toHaveProperty("message", "Verification required");
    }
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  test("tryAdminContext returns null and makes no client", async () => {
    expect(await tryAdminContext()).toBeNull();
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});
