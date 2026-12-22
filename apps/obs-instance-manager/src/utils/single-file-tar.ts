// A ustar archive holding one regular file owned by root, the shape
// dockerode's container.putArchive() expects. Avoids a tar dependency for
// the plugin token hand-over (SWIRL-442).
export function singleFileTar(name: string, data: Uint8Array, mode = 0o400): Buffer {
  if (Buffer.byteLength(name) > 100) throw new Error("tar name too long");
  const header = Buffer.alloc(512);
  const field = (offset: number, width: number, value: number) =>
    header.write(value.toString(8).padStart(width - 1, "0") + "\0", offset, "ascii");

  header.write(name, 0, "utf8");
  field(100, 8, mode);
  field(108, 8, 0); // uid
  field(116, 8, 0); // gid
  field(124, 12, data.length);
  field(136, 12, Math.floor(Date.now() / 1000));
  header.write("0", 156, "ascii"); // regular file
  header.write("ustar\0" + "00", 257, "ascii");

  // Checksum is computed with its own field read as spaces.
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");

  const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512);
  padded.set(data);
  return Buffer.concat([header, padded, Buffer.alloc(1024)]);
}
