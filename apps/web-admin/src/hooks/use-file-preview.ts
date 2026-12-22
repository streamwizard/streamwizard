import { useEffect, useState } from "react";

/**
 * An image file as something an <img> can show, or null while it is read. A
 * data URL rather than a blob URL: nothing to revoke, so the preview survives
 * a dialog mounting twice (React dev mode does that).
 */
export function useFilePreview(file: File | null): string | null {
  const [read, setRead] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => {
    if (!file) return;
    let current = true;
    const reader = new FileReader();
    reader.onload = () => current && setRead({ file, url: String(reader.result) });
    reader.readAsDataURL(file);
    return () => {
      current = false;
    };
  }, [file]);
  return read?.file === file ? read.url : null;
}
