#!/usr/bin/env node
// Offline image input check for Azure Vision Image Analysis (4.0, 3.2) and Face detection. Reads only the file
// header to identify the format and pixel dimensions, then compares them with the documented input limits.
// Never uploads or prints image content. Never contacts Azure.
// Exit codes: 0 = report written to stdout or --help, 1 = file/read error, 2 = usage/argument error.
import { openSync, closeSync, fstatSync, readSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HEADER_BYTES = 512 * 1024;
const MB = 1024 * 1024;
// Learn input requirements, checked 2026-11-29 (overview-image-analysis, concept-face-detection).
export const TARGETS = {
  "image-analysis-4.0": { formats: ["jpeg", "png", "gif", "bmp", "webp", "ico", "tiff", "mpo"], maxBytes: 20 * MB, minBytes: 1, minSide: 50, maxSide: 16000, exclusive: true, source: "https://learn.microsoft.com/azure/ai-services/computer-vision/overview-image-analysis#input-requirements" },
  "image-analysis-3.2": { formats: ["jpeg", "png", "gif", "bmp"], maxBytes: 4 * MB, minBytes: 1, minSide: 50, maxSide: 16000, exclusive: true, source: "https://learn.microsoft.com/azure/ai-services/computer-vision/overview-image-analysis#input-requirements" },
  "face-detect": { formats: ["jpeg", "png", "gif", "bmp"], maxBytes: 6 * MB, minBytes: 1024, source: "https://learn.microsoft.com/azure/ai-services/face/concept-face-detection#input-requirements" },
};

function usage() {
  return [
    "Usage: node inspect-image-input.mjs --file <image> --target image-analysis-4.0|image-analysis-3.2|face-detect",
    "",
    "Reads the image header offline (format, width, height, size) and compares it with the documented input",
    "limits for Azure Vision Image Analysis 4.0, Image Analysis 3.2 or Face detection. Never prints image content.",
    "Exit codes: 0 = report written or --help, 1 = file/read error, 2 = usage/argument error.",
  ].join("\n");
}

function jpegSize(b) {
  let i = 2;
  while (i + 1 < b.length) {
    if (b[i] !== 0xff) { i += 1; continue; }
    while (i + 1 < b.length && b[i + 1] === 0xff) i += 1;
    if (i + 1 >= b.length) break;
    const marker = b[i + 1];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    if (i + 3 >= b.length) break;
    const len = b.readUInt16BE(i + 2);
    if ((marker >= 0xc0 && marker <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (i + 8 >= b.length) break;
      return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    }
    if (len < 2) break;
    i += 2 + len;
  }
  return {};
}

function tiffSize(b) {
  const le = b[0] === 0x49;
  const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  if (b.length < 8) return {};
  const ifd = u32(4);
  if (ifd + 2 > b.length) return {};
  const n = u16(ifd);
  const out = {};
  for (let k = 0; k < n; k += 1) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > b.length) break;
    const tag = u16(e);
    const type = u16(e + 2);
    if (type !== 3 && type !== 4) continue;
    const val = type === 3 ? u16(e + 8) : u32(e + 8);
    if (tag === 256) out.width = val;
    if (tag === 257) out.height = val;
  }
  return out;
}

function icoSize(b) {
  if (b.length < 22) return {};
  const count = b.readUInt16LE(4);
  let best = {};
  let bestArea = 0;
  for (let k = 0; k < count; k += 1) {
    const off = 6 + k * 16;
    if (off + 16 > b.length) break;
    const width = b[off] || 256;
    const height = b[off + 1] || 256;
    if (width * height > bestArea) {
      bestArea = width * height;
      best = { width, height };
    }
  }
  return best;
}

export function sniff(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { format: "jpeg", ...jpegSize(b) };
  if (b.length >= 8 && b.toString("latin1", 0, 8) === "\x89PNG\r\n\x1a\n") {
    if (b.length >= 24 && b.toString("ascii", 12, 16) === "IHDR") return { format: "png", width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    return { format: "png" };
  }
  if (b.length >= 10 && /^GIF8[79]a$/.test(b.toString("latin1", 0, 6))) return { format: "gif", width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (b.length >= 22 && b.toString("latin1", 0, 2) === "BM") {
    const dibSize = b.readUInt32LE(14);
    if (dibSize === 12) return { format: "bmp", width: b.readUInt16LE(18), height: b.readUInt16LE(20) };
    if (b.length >= 26 && dibSize >= 40) return { format: "bmp", width: Math.abs(b.readInt32LE(18)), height: Math.abs(b.readInt32LE(22)) };
    return { format: "bmp" };
  }
  if (b.length >= 30 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") {
    const chunk = b.toString("latin1", 12, 16);
    if (chunk === "VP8X") return { format: "webp", width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
    if (chunk === "VP8 " && b.length >= 30) return { format: "webp", width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    if (chunk === "VP8L" && b.length >= 25) { const bits = b.readUInt32LE(21); return { format: "webp", width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }; }
    return { format: "webp" };
  }
  if (b.length >= 8 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 0x2a))) return { format: "tiff", ...tiffSize(b) };
  if (b.length >= 8 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return { format: "ico", ...icoSize(b) };
  if (b.length >= 12 && b.toString("latin1", 4, 8) === "ftyp") return { format: `isobmff:${b.toString("latin1", 8, 12).replace(/[^a-z0-9]/gi, "")}` };
  if (b.length >= 5 && b.toString("latin1", 0, 5) === "%PDF-") return { format: "pdf" };
  return { format: "unrecognized" };
}

export function evaluateImage({ byteLength, header, target }) {
  const t = TARGETS[target];
  if (!t) throw new Error("UNKNOWN_TARGET");
  const info = sniff(header);
  const hasParsedDims = Number.isInteger(info.width) && Number.isInteger(info.height);
  if (!hasParsedDims) { delete info.width; delete info.height; }
  const nonPositiveDims = hasParsedDims && (info.width <= 0 || info.height <= 0);
  const hasPositiveDims = hasParsedDims && !nonPositiveDims;
  const findings = [];
  const add = (code, severity, basis, detail) => findings.push({ code, severity, basis, detail });
  const supported = t.formats.includes(info.format);
  if (!supported) add("FORMAT_NOT_SUPPORTED", "error", "learn", `${info.format === "unrecognized" ? "The file is not a recognized image" : `Format ${info.format} is not accepted`} for ${target}; accepted: ${t.formats.join(", ")} (typically rejected with 400 InvalidImageFormat).`);
  if (byteLength < t.minBytes) add("FILE_TOO_SMALL", "error", "learn", `The file is ${byteLength} bytes; ${target} needs at least ${t.minBytes} bytes.`);
  if (target === "face-detect" ? byteLength > t.maxBytes : byteLength >= t.maxBytes) add("FILE_TOO_LARGE", "error", "learn", `The file is ${byteLength} bytes; ${target} requires ${target === "face-detect" ? "no larger than" : "less than"} ${t.maxBytes / MB} MB.`);
  if (nonPositiveDims) add("INVALID_DIMENSIONS", "error", "learn", `${info.width} x ${info.height} px; image width and height must be positive.`);
  if (t.minSide && hasPositiveDims) {
    if (info.width <= t.minSide || info.height <= t.minSide) add("DIMENSIONS_TOO_SMALL", "error", "learn", `${info.width} x ${info.height} px; ${target} requires images larger than ${t.minSide} x ${t.minSide} px (rejected with 400 InvalidImageSize).`);
    if (info.width >= t.maxSide || info.height >= t.maxSide) add("DIMENSIONS_TOO_LARGE", "error", "learn", `${info.width} x ${info.height} px; ${target} requires images smaller than ${t.maxSide} x ${t.maxSide} px.`);
  }
  if (target === "face-detect" && hasPositiveDims) {
    const scale = Math.max(1, Math.max(info.width / 1920, info.height / 1080));
    const minFace = Math.ceil(36 * scale);
    add("FACE_MIN_SIZE", "info", "learn", `Faces smaller than about ${minFace} x ${minFace} px in this image are not detected (36 x 36 px at 1920 x 1080, proportionally larger for bigger images). For identify and verify, Learn suggests frontal faces of at least 200 x 200 px.`);
  }
  if (supported && !hasParsedDims) add("DIMENSIONS_UNKNOWN", t.minSide ? "warning" : "info", "tool", "Dimensions could not be read from the header; only format and size were checked.");
  return {
    tool: "inspect-image-input",
    schemaVersion: 1,
    target,
    status: findings.some((f) => f.severity === "error")
      ? "failed_preflight"
      : findings.some((f) => f.severity === "warning") ? "passed_with_warnings" : "passed_local_checks",
    image: { format: info.format, byteLength, ...(hasParsedDims ? { width: info.width, height: info.height } : {}) },
    findings,
    checked: {
      formats: t.formats,
      ...(t.minSide ? { sidePixels: `more than ${t.minSide} and less than ${t.maxSide} per side` } : {}),
      fileSize: target === "face-detect" ? `${t.minBytes / 1024} KB to ${t.maxBytes / MB} MB` : `less than ${t.maxBytes / MB} MB`,
    },
    verify: "After resizing or converting, rerun this check on the new file and expect passed_local_checks, then resend the same file and expect HTTP 200.",
    source: t.source,
    limits: ["Header check only: it does not decode the image, detect faces or judge quality. MPO files share the JPEG signature and are detected as jpeg.", "Use the same file the app sends; URL inputs must also be reachable by the service (inaccessible URLs return 400 InvalidRequest)."],
  };
}

// Accept PowerShell-style -File / -Target in flag positions only (never mutates option values).
const KNOWN_FLAGS = new Set(["--help", "--file", "--target"]);
const normalizeFlag = (a) => (/^-[A-Za-z][A-Za-z-]+$/.test(a) ? `--${a.slice(1).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()}` : a);
const isKnownFlag = (a) => a === "-h" || KNOWN_FLAGS.has(normalizeFlag(a));
function parseCli(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = normalizeFlag(argv[i]);
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--file" || arg === "--target") {
      if (!argv[i + 1] || isKnownFlag(argv[i + 1])) throw new Error("USAGE");
      opts[arg.slice(2)] = argv[++i];
    } else throw new Error("USAGE");
  }
  if (!opts.file || !TARGETS[opts.target]) throw new Error("USAGE");
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseCli(process.argv.slice(2));
  } catch {
    process.stderr.write(`${usage()}\n`);
    process.exit(2);
  }
  if (opts.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  let fd;
  try {
    fd = openSync(resolve(opts.file), "r");
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error("NOT_A_FILE");
    const header = Buffer.alloc(Math.min(HEADER_BYTES, st.size));
    let read = 0;
    while (read < header.length) {
      const n = readSync(fd, header, read, header.length - read, read);
      if (n === 0) break;
      read += n;
    }
    const report = evaluateImage({ byteLength: st.size, header: header.subarray(0, read), target: opts.target });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (err) {
    const code = err?.code === "ENOENT" ? "FILE_NOT_FOUND" : err?.code || (typeof err?.message === "string" && /^[A-Z0-9_]+$/.test(err.message) ? err.message : "READ_ERROR");
    process.stderr.write(`${JSON.stringify({ error: String(code) })}\n`);
    process.exit(1);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

try {
  if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
    main();
  }
} catch {
  // Imported as module
}
