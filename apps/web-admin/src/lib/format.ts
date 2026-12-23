/** Renders a MB quantity as whole GB once it's large enough to be unwieldy in
 * raw MB (e.g. node RAM/VRAM/storage), falling back to a placeholder for
 * still-pending nodes that haven't self-reported a value yet. */
export function formatMb(mb: number | null | undefined, placeholder = "—"): string {
  if (mb == null) return placeholder;
  if (mb >= 1024) {
    const gb = mb / 1024;
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  return `${mb} MB`;
}

/** Compact elapsed time from a millisecond span: "45s", "12m", "3h 20m". */
export function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/** Memory, disks and traffic, in binary units: "4.7 GiB". For a file use formatFileSize. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

/** A bitrate in kbps, as Mbps from 1000 up. */
export function formatKbps(kbps: number | null | undefined, placeholder = "–"): string {
  if (kbps == null) return placeholder;
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${Math.round(kbps)} kbps`;
}

/** A file or upload: "512 B", "1.4 MB", "23 GB". */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}
