import { BundleRejected, type BundleEntry } from "./bundle-check.js";

/**
 * Minimal, dependency-free reader for POSIX ustar archives (ADR-034 upload).
 * Accepts regular files, directories, and links (the links are reported so the
 * safety check can refuse them). Extended headers (pax `x`/`g`, GNU `L`/`K`) and
 * base-256 sizes are refused: a bundle needs short paths, and refusing the rest
 * keeps the parser small enough to audit.
 */

export interface TarEntry extends BundleEntry {
  data: Buffer;
}

const BLOCK = 512;

function readString(buf: Buffer, start: number, length: number): string {
  const slice = buf.subarray(start, start + length);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul === -1 ? slice.length : nul).toString("utf8");
}

function readOctal(buf: Buffer, start: number, length: number): number {
  const text = readString(buf, start, length).trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) {
    throw new BundleRejected("UNSUPPORTED_ENTRY", `bad numeric field: ${text}`);
  }
  return parseInt(text, 8);
}

function isZeroBlock(buf: Buffer, start: number): boolean {
  for (let i = start; i < start + BLOCK; i++) if (buf[i] !== 0) return false;
  return true;
}

export function parseTar(buf: Buffer): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  while (offset + BLOCK <= buf.length) {
    if (isZeroBlock(buf, offset)) break;

    const magic = readString(buf, offset + 257, 6);
    if (!magic.startsWith("ustar")) {
      throw new BundleRejected("UNSUPPORTED_ENTRY", "archive is not ustar");
    }
    const typeflag = String.fromCharCode(buf[offset + 156] ?? 0);
    const name = readString(buf, offset, 100);
    const prefix = readString(buf, offset + 345, 155);
    const path = prefix ? `${prefix}/${name}` : name;
    const size = readOctal(buf, offset + 124, 12);
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > buf.length) {
      throw new BundleRejected("UNSUPPORTED_ENTRY", `truncated entry: ${path}`);
    }

    let kind: TarEntry["kind"];
    switch (typeflag) {
      case "0":
      case "\0":
        kind = "file";
        break;
      case "5":
        kind = "dir";
        break;
      case "1":
        kind = "hardlink";
        break;
      case "2":
        kind = "symlink";
        break;
      default:
        // Includes pax `x`/`g` and GNU `L`/`K` extended headers, devices, fifos.
        kind = "other";
    }

    entries.push({
      path,
      kind,
      size: kind === "file" ? size : 0,
      data: kind === "file" ? buf.subarray(dataStart, dataEnd) : Buffer.alloc(0),
    });
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
  }
  return entries;
}
