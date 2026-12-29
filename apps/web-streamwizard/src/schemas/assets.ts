import { guidSchema } from "@repo/schemas/ids";
import { z } from "zod";

/** Largest single file the media library accepts. */
export const MAX_ASSET_FILE_BYTES = 10 * 1024 * 1024;

/** Most files one move or delete takes. The library sends more in parts. */
export const MAX_ASSETS_PER_CALL = 100;

export const MAX_FOLDER_NAME = 64;
const MAX_FILE_NAME = 128;

/** The top level of the library has no id. */
const folderIdSchema = guidSchema.nullable();

export const createAssetUploadSchema = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(100),
  sizeBytes: z
    .number()
    .int("Can't read that file's size.")
    .positive("Can't read that file's size.")
    .max(MAX_ASSET_FILE_BYTES, "Files can be up to 10MB."),
  folderId: folderIdSchema.optional(),
});

// Names are only shown, never part of a path, so any script and emoji will do.
// Control and direction characters make a name look like something it isn't.
export const HIDDEN_CHARACTERS = /[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

const nameSchema = (max: number) =>
  z
    .string()
    .trim()
    .min(1, "Give it a name first.")
    // Counted like the database does: an emoji is one character.
    .refine((name) => [...name].length <= max, `Keep the name under ${max + 1} characters.`)
    .refine((name) => name.search(HIDDEN_CHARACTERS) === -1, "That name has characters nobody can see. Type it again.");

export const mediaFolderNameSchema = nameSchema(MAX_FOLDER_NAME);

export const createMediaFolderSchema = z.object({ name: mediaFolderNameSchema, parentId: folderIdSchema });
export const renameMediaFolderSchema = z.object({ folderId: guidSchema, name: mediaFolderNameSchema });
export const deleteMediaFolderSchema = z.object({ folderId: guidSchema });

export const moveMediaSchema = z
  .object({
    assetIds: z.array(guidSchema).max(MAX_ASSETS_PER_CALL),
    folderIds: z.array(guidSchema).max(MAX_ASSETS_PER_CALL),
    targetId: folderIdSchema,
  })
  .refine((move) => move.assetIds.length + move.folderIds.length > 0, "Pick something to move first.");

/** The folders of a dropped folder, each as the names on the way to it. */
export const ensureMediaFoldersSchema = z.object({
  parentId: folderIdSchema,
  paths: z.array(z.array(mediaFolderNameSchema).min(1).max(32)).min(1).max(200, "That's more than 200 folders. Upload it in parts."),
});

export const deleteAssetsSchema = z.object({ assetIds: z.array(guidSchema).min(1).max(MAX_ASSETS_PER_CALL) });

export const findMediaUsesSchema = deleteAssetsSchema;
export const downloadMediaSchema = deleteAssetsSchema;

/** `name` is without its extension: that stays what it is. */
export const renameAssetSchema = z.object({ assetId: guidSchema, name: nameSchema(MAX_FILE_NAME) });
