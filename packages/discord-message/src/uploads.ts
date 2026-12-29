import type { BuiltMessage, EmbedElement, MessageElement, MessagePicture } from "./schema";

/** Every picture an embed has a place for. */
const embedPictures = ({ author, picture, image, footerPicture }: EmbedElement): (MessagePicture | undefined)[] => [
  author?.picture,
  picture,
  image,
  footerPicture,
];

function picturesOf(element: MessageElement): (MessagePicture | null | undefined)[] {
  if (element.type === "banner") return [element.image, element.picture];
  return element.type === "embed" ? embedPictures(element) : [];
}

const uploadsOf = (element: MessageElement): string[] =>
  picturesOf(element).flatMap((picture) => (picture && typeof picture === "object" ? [picture.url] : []));

/** The address of every picture somebody uploaded for this message, for the check that it is one of ours. */
export const uploadedPictures = (message: BuiltMessage): { elementId: string; url: string }[] =>
  message.elements.flatMap((element) => uploadsOf(element).map((url) => ({ elementId: element.id, url })));
