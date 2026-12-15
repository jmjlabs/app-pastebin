import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const SLUG_ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * Generates a cryptographically random Base62 slug using rejection sampling
 * (`byte < 248`, since `248 = 4 * 62`) to eliminate modulo bias completely.
 */
export function generateRandomSlug(length = 10): string {
  const out: string[] = [];
  while (out.length < length) {
    const buf = randomBytes(length * 2);
    for (let i = 0; i < buf.length && out.length < length; i++) {
      const b = buf[i]!;
      if (b < 248) {
        out.push(SLUG_ALPHABET[b % 62]!);
      }
    }
  }
  return out.join("");
}

export function generateDeleteToken(): string {
  return randomBytes(24).toString("base64url");
}

export function hashTokenSha256(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function verifyTokenConstantTime(candidateToken: string, expectedHexHash: string): boolean {
  const candidateHex = hashTokenSha256(candidateToken);
  if (candidateHex.length !== expectedHexHash.length) {
    return false;
  }
  return timingSafeEqual(
    Buffer.from(candidateHex, "utf8"),
    Buffer.from(expectedHexHash, "utf8")
  );
}

export function escapeHtml(unsafe: string): string {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
