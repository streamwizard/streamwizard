import { ImageFileError } from "./image-file/bytes";
import { readImageFile } from "./image-file/read";
import { animatedSizeProblem } from "./media";

export const UPLOAD_MISMATCH = "The uploaded file didn't match what was announced. Try again.";
const NOT_PREPARED = "That image wasn't prepared for the site. Reload the page and upload it again.";

interface AnnouncedUpload {
  mime_type: string;
  width: number | null;
  height: number | null;
}

/**
 * The server's check of a finished upload, on the bytes that were stored: the
 * type and size it announced, nothing in the file but the picture, and no
 * animation that is too heavy.
 * Returns the problem as a message for the admin, or null.
 */
export function checkStoredUpload(bytes: Uint8Array<ArrayBuffer>, announced: AnnouncedUpload): string | null {
  try {
    const image = readImageFile(bytes);
    const matches =
      image.type === announced.mime_type && image.width === announced.width && image.height === announced.height;
    if (!matches) return UPLOAD_MISMATCH;
    if (Buffer.compare(image.bytes, bytes) !== 0) return NOT_PREPARED;
    return animatedSizeProblem(image);
  } catch (error) {
    if (error instanceof ImageFileError) return error.message;
    throw error;
  }
}
