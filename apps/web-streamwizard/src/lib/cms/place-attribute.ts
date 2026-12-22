import type { PostPlace } from "@repo/schemas/cms-preview-messages";

// Where in the post an element is, in its HTML. Only the editor's preview asks
// for it (preview-post.tsx): no other page has these attributes.

export interface PlaceAttribute {
  "data-place": string;
}

export function placeAttribute(place: PostPlace | null): PlaceAttribute | undefined {
  return place ? { "data-place": JSON.stringify(place) } : undefined;
}

type Field = Extract<PostPlace, { kind: "field" }>["field"];
const field = (name: Field) => placeAttribute({ kind: "field", field: name });

export const FIELD_PLACES: Record<Field, PlaceAttribute | undefined> = {
  title: field("title"),
  summary: field("summary"),
  coverAssetId: field("coverAssetId"),
};
