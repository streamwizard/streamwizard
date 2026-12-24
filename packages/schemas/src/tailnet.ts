/** An IPv4 address inside 100.64.0.0/10, the range Tailscale gives its machines (`tailscale ip -4`). */
export function isTailnetIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  const [first, second] = parts;
  return parts.length === 4 && first === 100 && second !== undefined && second >= 64 && second <= 127;
}
