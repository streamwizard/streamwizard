import { R2Storage } from "@repo/storage";
import { env } from "@/env";

/** Client for the Cloud OBS bucket (MinIO), with rest-api's long-lived
 *  storage key. Only the storage sweep uses it; nodes get scoped STS keys
 *  from storage-credentials.ts instead. */
export const obsStorage = new R2Storage({
  endpoint: env.OBS_S3_ENDPOINT,
  region: env.OBS_S3_REGION,
  accessKeyId: env.OBS_S3_ACCESS_KEY,
  secretAccessKey: env.OBS_S3_SECRET_KEY,
  bucket: env.OBS_S3_BUCKET,
});
