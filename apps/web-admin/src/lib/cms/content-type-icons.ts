import type { ContentType } from "@repo/cms";
import { BookOpen, Box, Newspaper, type LucideIcon } from "lucide-react";

/** The icon on "New guide" and the like. */
export const CONTENT_TYPE_ICONS: Record<ContentType, LucideIcon> = { blog: Newspaper, guide: BookOpen, challenge: Box };
