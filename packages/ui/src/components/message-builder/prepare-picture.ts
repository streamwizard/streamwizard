import { BANNER_RECOMMENDED_SIZE, bannerSize } from "@repo/discord-message";

/** Three times the size Discord shows it in. More can't be seen. */
const MAX_WIDTH = BANNER_RECOMMENDED_SIZE.width * 3;

/** The middle of a picture in the shape of a banner, and how large to draw it. */
export function cropToBanner({ width, height }: { width: number; height: number }, tall?: boolean) {
  const shape = bannerSize(tall);
  const ratio = shape.width / shape.height;
  const cropWidth = Math.min(width, height * ratio);
  const cropHeight = cropWidth / ratio;
  const scale = Math.min(1, MAX_WIDTH / cropWidth);
  return {
    x: (width - cropWidth) / 2,
    y: (height - cropHeight) / 2,
    cropWidth,
    cropHeight,
    width: Math.max(1, Math.round(cropWidth * scale)),
    height: Math.max(1, Math.round(cropHeight * scale)),
  };
}

/** All of a picture, small enough to fit in a square of `max`. */
export function fitWithin({ width, height }: { width: number; height: number }, max: number) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { x: 0, y: 0, cropWidth: width, cropHeight: height, width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Draws a picture again, no larger than needed, so a photo straight from a
 * phone works. A gif stays as it is, or it would stop moving, and so does
 * anything the browser can't draw.
 */
async function redraw(file: File, cut: (size: { width: number; height: number }) => ReturnType<typeof cropToBanner>): Promise<File> {
  if (file.type === "image/gif") return file;
  try {
    const picture = await createImageBitmap(file);
    const { x, y, cropWidth, cropHeight, width, height } = cut(picture);
    const canvas = Object.assign(document.createElement("canvas"), { width, height });
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.imageSmoothingQuality = "high";
    context.drawImage(picture, x, y, cropWidth, cropHeight, 0, 0, width, height);
    picture.close();
    // A png can be see-through, and a jpeg would turn that black.
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, file.type, 0.9));
    return blob && blob.type === file.type ? new File([blob], file.name, { type: file.type }) : file;
  } catch {
    return file;
  }
}

/** Cuts a picture to the shape of a banner. */
export const prepareBanner = (file: File, tall?: boolean): Promise<File> => redraw(file, (size) => cropToBanner(size, tall));

/** A picture in an embed keeps its shape. `max`: its longest side, in pixels. */
export const preparePicture = (file: File, max: number): Promise<File> => redraw(file, (size) => fitWithin(size, max));
