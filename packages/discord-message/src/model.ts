import {
  DEFAULT_THEME_ID,
  MESSAGE_VERSION,
  type BannerElement,
  type BuiltMessage,
  type ButtonDraft,
  type ElementDraft,
  type EmbedElement,
  type EmbedField,
  type FoldoutItem,
  type FoldoutItemDraft,
  type MenuRole,
  type MenuRoleDraft,
  type MessageButton,
  type MessageElement,
} from "./schema";
import { getTheme } from "./themes";

// Pure edits on a message. Every one returns a new message and leaves the
// input alone, so the builder can hand the result straight to onChange.

const newId = (): string => crypto.randomUUID();

const DEFAULT_ACCENT = getTheme(DEFAULT_THEME_ID).accent;

export const createButton = (draft: ButtonDraft): MessageButton => ({ ...draft, id: newId() }) as MessageButton;

const BLANK_ITEM: FoldoutItemDraft = { label: "", description: "", text: "", expanded: false };

export const createFoldoutItem = (draft: FoldoutItemDraft = BLANK_ITEM): FoldoutItem => ({ ...draft, id: newId() });

const BLANK_ROLE: MenuRoleDraft = { roleId: "", label: "", description: "", emoji: "" };

export const createMenuRole = (draft: MenuRoleDraft = BLANK_ROLE): MenuRole => ({ ...draft, id: newId() });

export function createElement(draft: ElementDraft): MessageElement {
  if (draft.type === "banner") return { ...draft, id: newId() };
  if (draft.type === "buttons") return { ...draft, id: newId(), buttons: draft.buttons.map(createButton) };
  if (draft.type === "roles") return { ...draft, id: newId(), roles: draft.roles.map((role) => createMenuRole(role)) };
  if (draft.type === "foldout") return { ...draft, id: newId(), items: draft.items.map((item) => createFoldoutItem(item)) };
  return { ...draft, id: newId(), fields: draft.fields.map((field) => ({ ...field, id: newId() })) };
}

export function createMessage(drafts: readonly ElementDraft[] = [], themeId: string = DEFAULT_THEME_ID): BuiltMessage {
  return { version: MESSAGE_VERSION, themeId, elements: drafts.map(createElement) };
}

/** Puts an element in, or back: at this place in the list, or at the end. */
export function insertElement(message: BuiltMessage, element: MessageElement, at = message.elements.length): BuiltMessage {
  return { ...message, elements: [...message.elements.slice(0, at), element, ...message.elements.slice(at)] };
}

/** A text block that comes in our own colour gets the one of the message's theme. */
export function addElement(message: BuiltMessage, draft: ElementDraft, at?: number): BuiltMessage {
  const element = createElement(draft);
  const inTheme = element.type === "embed" && element.color === DEFAULT_ACCENT ? { ...element, color: getTheme(message.themeId).accent } : element;
  return insertElement(message, inTheme, at);
}

export function removeElement(message: BuiltMessage, elementId: string): BuiltMessage {
  return { ...message, elements: message.elements.filter((el) => el.id !== elementId) };
}

/** The list with one item moved to where `overId` sits now. Unknown ids give the same list back. */
export function moveById<T extends { id: string }>(list: T[], id: string, overId: string): T[] {
  const from = list.findIndex((item) => item.id === id);
  const to = list.findIndex((item) => item.id === overId);
  if (from === -1 || to === -1 || from === to) return list;
  const next = [...list];
  const [moved] = next.splice(from, 1);
  if (!moved) return list;
  next.splice(to, 0, moved);
  return next;
}

/** Moves an element to where `overId` sits now. Unknown ids leave the message as it was. */
export function moveElement(message: BuiltMessage, elementId: string, overId: string): BuiltMessage {
  const elements = moveById(message.elements, elementId, overId);
  return elements === message.elements ? message : { ...message, elements };
}

export function updateElement<T extends MessageElement>(
  message: BuiltMessage,
  elementId: string,
  patch: Partial<Omit<T, "id" | "type">>,
): BuiltMessage {
  return {
    ...message,
    elements: message.elements.map((el) => (el.id === elementId ? ({ ...el, ...patch } as MessageElement) : el)),
  };
}

const mapEmbedFields = (message: BuiltMessage, embedId: string, map: (fields: EmbedField[]) => EmbedField[]) =>
  updateElement<EmbedElement>(message, embedId, {
    fields: map(message.elements.find((el): el is EmbedElement => el.id === embedId && el.type === "embed")?.fields ?? []),
  });

export function addEmbedField(message: BuiltMessage, embedId: string, inline = true): BuiltMessage {
  return mapEmbedFields(message, embedId, (fields) => [...fields, { id: newId(), name: "", value: "", inline }]);
}

export function updateEmbedField(
  message: BuiltMessage,
  embedId: string,
  fieldId: string,
  patch: Partial<Omit<EmbedField, "id">>,
): BuiltMessage {
  return mapEmbedFields(message, embedId, (fields) => fields.map((f) => (f.id === fieldId ? { ...f, ...patch } : f)));
}

export function removeEmbedField(message: BuiltMessage, embedId: string, fieldId: string): BuiltMessage {
  return mapEmbedFields(message, embedId, (fields) => fields.filter((f) => f.id !== fieldId));
}

/**
 * Restyles the message: the banners, and the text blocks that have the colour
 * of the theme before it. A picture or a colour somebody picked themselves stays.
 */
export function applyTheme(message: BuiltMessage, themeId: string): BuiltMessage {
  const before = getTheme(message.themeId).accent;
  const { accent } = getTheme(themeId);
  return {
    ...message,
    themeId,
    elements: message.elements.map((el) => (el.type === "embed" && el.color === before ? { ...el, color: accent } : el)),
  };
}

/** The parts of a banner's look that can go on the others too. */
type BannerLook = "style" | "layout" | "image" | "backdrop";

const settled = (value: object | null | undefined): string =>
  JSON.stringify(Object.entries(value ?? {}).filter(([, set]) => set !== undefined).sort(([a], [b]) => a.localeCompare(b)));

/** Whether another banner looks different in one of these. */
export const bannersDiffer = (message: BuiltMessage, banner: BannerElement, looks: readonly BannerLook[]): boolean =>
  message.elements.some((el) => el.type === "banner" && looks.some((look) => settled(el[look]) !== settled(banner[look])));

/** Gives every banner these from this one. What it doesn't have is taken off the others. */
export function copyToBanners(message: BuiltMessage, banner: BannerElement, looks: readonly BannerLook[]): BuiltMessage {
  const copied = Object.fromEntries(looks.map((look) => [look, banner[look]]));
  return { ...message, elements: message.elements.map((el) => (el.type === "banner" ? { ...el, ...copied } : el)) };
}
