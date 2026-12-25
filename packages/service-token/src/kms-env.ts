import { z } from "zod";
import { isServiceName, type ServiceName } from "./policy";

// The settings of a signing key that stays in Infisical KMS. Imports no crypto,
// so an app's env schema can use it (see signing-jwk.ts).

const fields = {
  /** Plain http only to this machine: the login goes to it. */
  INFISICAL_KMS_URL: z
    .url("must be the address of Infisical")
    .refine((url) => /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)([:/]|$))/.test(url), "must start with https://"),
  /** `<service>.<key id>`, for example web-admin.3f2a91c4-... */
  KMS_KEY_ID: z.string().transform((raw, ctx) => {
    const dot = raw.indexOf(".");
    const service = raw.slice(0, dot);
    const keyId = z.uuid().safeParse(raw.slice(dot + 1));
    if (dot < 1 || !isServiceName(service) || !keyId.success) {
      ctx.addIssue({ code: "custom", message: "must be <service>.<key id>" });
      return z.NEVER;
    }
    return { service: service as ServiceName, keyId: keyId.data };
  }),
  KMS_CLIENT_ID: z.string().min(1),
  KMS_CLIENT_SECRET: z.string().min(1),
};

const kmsEnvSchema = z.object(fields);

/** A check that keeps the text as it is: the app's env only has to be right, this package reads it. */
const checked = <T extends z.ZodType>(field: T) =>
  z.string().superRefine((raw, ctx) => {
    for (const { message } of field.safeParse(raw).error?.issues ?? []) ctx.addIssue({ code: "custom", message });
  });

/**
 * The KMS settings for an app's env schema: `...kmsEnv(process.env.KMS_KEY_ID)`.
 * With KMS_KEY_ID the other three are required, so an app with half of them
 * doesn't start.
 */
export function kmsEnv(kmsKeyId: string | undefined) {
  const field = (schema: z.ZodType) => (kmsKeyId ? checked(schema) : z.string().optional());
  return {
    INFISICAL_KMS_URL: field(fields.INFISICAL_KMS_URL),
    KMS_KEY_ID: field(fields.KMS_KEY_ID),
    KMS_CLIENT_ID: field(fields.KMS_CLIENT_ID),
    KMS_CLIENT_SECRET: field(fields.KMS_CLIENT_SECRET),
  };
}

export interface KmsSigningKey {
  url: string;
  service: ServiceName;
  keyId: string;
  /** The login of the machine identity that may use the keys. */
  clientId: string;
  clientSecret: string;
}

/** The KMS settings, or null without KMS_KEY_ID. Throws with the names of the wrong settings, never their values. */
export function kmsSigningKey(env: Record<string, string | undefined>): KmsSigningKey | null {
  if (!env.KMS_KEY_ID) return null;
  const parsed = kmsEnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; "));
  }
  const { INFISICAL_KMS_URL, KMS_KEY_ID, KMS_CLIENT_ID, KMS_CLIENT_SECRET } = parsed.data;
  return { url: INFISICAL_KMS_URL, ...KMS_KEY_ID, clientId: KMS_CLIENT_ID, clientSecret: KMS_CLIENT_SECRET };
}
