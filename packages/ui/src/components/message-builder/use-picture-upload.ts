"use client";

import { useEffect, useRef, useState } from "react";
import { validateBannerImage } from "@repo/discord-message";
import type { PickImage } from "./types";

interface PictureUploadOptions {
  /** Stores the file and gives its address. Undefined where there is no storage for uploads. */
  store: ((file: File) => Promise<string>) | undefined;
  /** Opens the app's own window for a picture. */
  pick?: PickImage;
  /** Makes it the size it is shown in. */
  prepare: (file: File) => Promise<File>;
  onStored: (url: string) => void;
}

/** What the button for a picture says. `choose`: it opens a window with more than uploading. */
export const pictureLabel = (hasOne: boolean, choose: boolean) => (hasOne ? "Use another picture" : choose ? "Choose a picture" : "Upload a picture");

/** One place for a picture somebody picks or drops: what is going on, and what went wrong. */
export function usePictureUpload({ store, pick, prepare, onStored }: PictureUploadOptions) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // An upload takes a while, and the message can change in the meantime.
  const latest = useRef(onStored);
  useEffect(() => {
    latest.current = onStored;
  });

  /** Whether it went well. What it throws is the sentence to show. */
  const take = async (find: () => Promise<string | null>, failed: string): Promise<boolean> => {
    setError(null);
    try {
      const url = await find();
      if (url) latest.current(url);
      return true;
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : failed);
      return false;
    }
  };

  /** The file as it is stored. Throws the sentence to show when it can't be used. */
  const ready = async (file: File): Promise<File> => {
    const picture = await prepare(file);
    const [issue] = validateBannerImage(picture);
    if (issue) throw new Error(issue.message);
    return picture;
  };

  /** Whether it is there. */
  const upload = async (file: File | undefined): Promise<boolean> => {
    if (!file || !store) return false;
    setUploading(true);
    const done = await take(async () => store(await ready(file)), "Couldn't upload that image. Try again?");
    setUploading(false);
    return done;
  };

  const choose = pick && (() => take(() => pick(ready), "Couldn't use that image. Try again?"));

  return { upload, choose, uploading, error };
}
