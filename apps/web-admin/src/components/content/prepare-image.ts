import { WRONG_TYPE, MAX_DIMENSION, isCmsImageType } from "@/lib/cms/media/media";
import { ImageFileError, UNREADABLE, type ImageFile } from "@/lib/cms/media/image-file/bytes";
import { readImageFile } from "@/lib/cms/media/image-file/read";

// Browser side: turns the file an admin picked into the one we store.

/** Twice the widest column on the site, for sharp screens. */
export const MAX_IMAGE_WIDTH = 2560;

const JPEG_QUALITY = 0.92;
const WEBP_QUALITY = 0.9;
/** At full quality browsers write WebP without loss. */
const LOSSLESS = 1;

type Redraw = (file: Blob, source: ImageFile) => Promise<Uint8Array<ArrayBuffer>>;

/** Draws the image upright on a canvas, at most MAX_IMAGE_WIDTH wide, and encodes it again. */
const redrawOnCanvas: Redraw = async (file, source) => {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, MAX_IMAGE_WIDTH / bitmap.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const quality = source.type === "image/jpeg" ? JPEG_QUALITY : source.lossless ? LOSSLESS : WEBP_QUALITY;
    // A browser that can't write WebP gives a PNG here. The type is read back from the bytes.
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, source.type, quality));
    if (!blob) throw new Error("nothing encoded");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bitmap.close();
  }
};

/**
 * JPEG, PNG and WebP are drawn again: upright and no wider than the site
 * needs. When that doesn't change the picture, the smaller of the two files
 * wins, so a small screenshot stays small and sharp. Animated images and AVIF
 * don't survive a canvas and keep their own pixels. Whichever it is, only the
 * picture itself is in the result, or this throws an ImageFileError.
 */
export async function prepareImage(file: Blob, redraw: Redraw = redrawOnCanvas): Promise<ImageFile> {
  if (!isCmsImageType(file.type)) throw new ImageFileError(WRONG_TYPE);
  const source = readImageFile(new Uint8Array(await file.arrayBuffer()));
  if (Math.max(source.width, source.height) > MAX_DIMENSION) {
    throw new ImageFileError(`That image is too large. The limit is ${MAX_DIMENSION} pixels on each side.`);
  }
  if (source.animated || source.type === "image/avif" || source.type === "image/gif") return source;

  const redrawn = await redraw(file, source).then(readImageFile, () => {
    throw new ImageFileError(UNREADABLE);
  });
  if (source.turned || source.width > MAX_IMAGE_WIDTH) return redrawn;
  return source.bytes.length <= redrawn.bytes.length ? source : redrawn;
}
