import type { BuiltMessage, MessageElement } from "@repo/discord-message";

/** What a part of a message is called for a screen reader, and when it was deleted. */
export const elementName = (element: MessageElement): string => {
  if (element.type === "banner") return `${element.text || "Blank"} banner`;
  if (element.type === "buttons") return "button row";
  if (element.type === "roles") return "role dropdown";
  if (element.type === "foldout") return `${element.items[0]?.label || "Untitled"} fold-out`;
  return `${element.title || "Untitled"} embed`;
};

/** Which one of its kind it is, when the message has more: "1 of 2". */
export const placeOf = ({ elements }: BuiltMessage, { id, type }: MessageElement): string | undefined => {
  const alike = elements.filter((element) => element.type === type);
  return alike.length > 1 ? `${alike.findIndex((element) => element.id === id) + 1} of ${alike.length}` : undefined;
};
