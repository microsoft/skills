#!/usr/bin/env node
// Offline scanner for retired or retiring Azure AI REST API versions in local source, config and notebook files.
// Prints relative file paths, line numbers, the matched product/version label and the public lifecycle entry.
// Never prints line content, so keys or connection strings on the same line are not echoed. Never contacts Azure.
// Exit codes: 0 = report written to stdout or --help, 1 = file/read error, 2 = usage/argument error.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_MAX_FILES = 5000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_FINDINGS = 500;
const MAX_LINE_CHARS = 20000;
// Only dependency, VCS, cache and build-output directories. Source-like names (packages, bin, env, output) are scanned.
const SKIP_DIRS = new Set(["node_modules", ".git", ".hg", ".svn", "obj", "dist", "build", "out", "target", ".venv", "venv", "__pycache__", ".next", ".nuget", ".terraform", "coverage", ".idea", ".vs"]);
const MAX_REPORTED_SKIPS = 20;
const TEXT_EXTENSIONS = new Set([".py", ".ipynb", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".cs", ".java", ".kt", ".go", ".rb", ".php", ".ps1", ".psm1", ".sh", ".bash", ".zsh", ".json", ".jsonc", ".yaml", ".yml", ".xml", ".config", ".ini", ".toml", ".env", ".properties", ".bicep", ".tf", ".http", ".rest", ".swift", ".rs", ".cpp", ".c", ".h", ".scala", ".r", ".m", ".vb", ".fs", ".txt", ".md", ".vue", ".svelte", ".razor", ".cshtml", ".html", ".htm", ".gradle", ".kts", ".dart", ".lua", ".pl", ".csproj", ".props", ".targets", ".cfg", ".conf"]);
const CHECKED = "2026-11-29";
const OPEN_FLAGS = constants.O_RDONLY | (process.platform === "win32" ? 0 : (constants.O_NOFOLLOW ?? 0));

const DI_GUIDE = "https://learn.microsoft.com/azure/ai-services/document-intelligence/versioning/migration-guide-overview";
const CU_GUIDE = "https://learn.microsoft.com/azure/ai-services/content-understanding/how-to/migration-preview-to-ga";
const STT_REST = "https://learn.microsoft.com/azure/ai-services/speech-service/rest-speech-to-text";
const CV_NEW = "https://learn.microsoft.com/azure/ai-services/computer-vision/whats-new";
const CV_MIG = "https://learn.microsoft.com/azure/ai-services/computer-vision/migration-options";
const LANG_MIG = "https://learn.microsoft.com/azure/ai-services/language-service/reference/migrate";
const LANG_LATEST = "https://learn.microsoft.com/azure/ai-services/language-service/reference/migrate-language-service-latest";
const LANG_ANALYZE_REST = "https://learn.microsoft.com/rest/api/language/analyze-text/analyze-text?view=rest-language-analyze-text-2025-11-01";
const QNA = "https://learn.microsoft.com/azure/bot-service/bot-builder-concept-luis";
const FACE_ATTR = "https://learn.microsoft.com/azure/ai-services/face/concept-face-detection#attributes";
const TRANSLATOR_V3 = "https://learn.microsoft.com/azure/ai-services/translator/text-translation/how-to/migrate-to-v3";
const TRANSLATOR_2026 = "https://learn.microsoft.com/azure/ai-services/translator/text-translation/how-to/migrate-to-2026-06-06";

export const RULES = [
  { id: "di-preview-2024", product: "Document Intelligence", re: /\/documentintelligence\/[^\s"'`]*api-version=(2024-07-31-preview|2024-02-29-preview|2023-10-31-preview)\b/i, status: "retired", date: "2026-06-30", replacement: "api-version=2024-11-30 (v4.0); retrain custom models built on the preview", basis: "learn", source: DI_GUIDE },
  { id: "di-formrecognizer-preview", product: "Document Intelligence", re: /\/formrecognizer\/[^\s"'`]*api-version=(2022-06-30-preview|2023-02-28-preview)\b/i, status: "legacy-unsupported", replacement: "api-version=2024-11-30 (v4.0)", basis: "legacy", source: DI_GUIDE },
  { id: "di-v2.0", product: "Document Intelligence", re: /\/formrecognizer\/(v2\.0)(?=[\/"'`\s?]|$)/i, status: "legacy-unsupported", replacement: "api-version=2024-11-30 (v4.0)", basis: "legacy", source: DI_GUIDE },
  { id: "di-v2.1", product: "Document Intelligence", re: /\/formrecognizer\/(v2\.1)(?=[\/"'`\s?]|$)/i, status: "retiring", date: "2027-09-15", replacement: "api-version=2024-11-30 (v4.0)", basis: "learn", source: DI_GUIDE },
  { id: "di-2022-08-31", product: "Document Intelligence", re: /\/formrecognizer\/[^\s"'`]*api-version=(2022-08-31)\b/i, status: "retiring", date: "2029-03-30", replacement: "api-version=2024-11-30 (v4.0)", basis: "learn", source: DI_GUIDE },
  { id: "cu-preview", product: "Content Understanding", re: /\/contentunderstanding\/[^\s"'`]*api-version=(2024-12-01-preview|2025-05-01-preview)\b/i, status: "retired", replacement: "api-version=2025-11-01 (GA); recreate analyzers from the updated definition", basis: "learn", source: CU_GUIDE },
  { id: "stt-retired", product: "Speech to text REST", re: /\/speechtotext\/(v3\.0|v3\.2-preview\.1|v3\.2-preview\.2)(?=[\/"'`\s?]|$)/i, status: "retired", date: "2026-03-31", replacement: "/speechtotext/...?api-version=2025-10-15", basis: "learn", source: STT_REST, note: "Migrate to 2025-10-15. If other calls on this version still succeed, reproduce any unrelated failure on 2025-10-15 before blaming retirement." },
  { id: "stt-2024-05-15-preview", product: "Speech to text REST", re: /\/speechtotext\/[^\s"'`]*api-version=(2024-05-15-preview)\b/i, status: "retiring", date: "to be announced", replacement: "api-version=2025-10-15", basis: "learn", source: STT_REST },
  { id: "stt-versioned-path", product: "Speech to text REST", re: /\/speechtotext\/(v3\.1|v3\.2)(?=[\/"'`\s?]|$)/i, status: "legacy", replacement: "/speechtotext/...?api-version=2025-10-15 (no retirement date published for this version)", basis: "learn", source: STT_REST },
  { id: "cv-legacy", product: "Azure Vision (Computer Vision)", re: /\/vision\/(v1\.0|v2\.0|v3\.0|v3\.1)(?=[\/"'`\s?]|$)/i, status: "retired", date: "2026-09-13", replacement: "Image Analysis 4.0 (api-version=2024-02-01) or v3.2, both retiring 2028-09-25 per Learn, so plan a further migration; for OCR, Document Intelligence Read", basis: "learn", source: CV_NEW },
  { id: "cv-v2.1", product: "Azure Vision (Computer Vision)", re: /\/vision\/(v2\.1)(?=[\/"'`\s?]|$)/i, status: "legacy-unsupported", replacement: "Image Analysis 4.0 (api-version=2024-02-01) or v3.2, both retiring 2028-09-25 per Learn", basis: "legacy", source: CV_NEW },
  { id: "cv-ia4-preview", product: "Azure Vision Image Analysis 4.0", re: /(?:imageanalysis:[a-z]+\?[^\s"'`]*api-version=(2022-07-31-preview|2022-10-12-preview|2023-02-01-preview|2023-04-01-preview|2023-07-01-preview|v4\.0-preview\.1)\b|\/computervision\/(v4\.0-preview\.1)\/)/i, status: "retired", date: "2025-03-31", replacement: "api-version=2024-02-01 (or 2023-10-01)", basis: "learn", source: CV_NEW },
  { id: "cv-ia4-ga", product: "Azure Vision Image Analysis 4.0", re: /imageanalysis:[a-z]+\?[^\s"'`]*api-version=(2023-10-01|2024-02-01)\b/i, status: "retiring", date: "2028-09-25", replacement: "plan a migration; see the Image Analysis migration options", basis: "learn", source: CV_MIG },
  { id: "cv-v3.2-analyze", product: "Azure Vision Image Analysis 3.2", re: /\/vision\/(v3\.2)\/(analyze|describe|tag|detect|areaOfInterest|generateThumbnail|models)/i, status: "retiring", date: "2028-09-25", replacement: "plan a migration; see the Image Analysis migration options", basis: "learn", source: CV_MIG },
  { id: "language-analyze-text-preview", product: "Azure Language", re: /\/language\/:analyze-text\?[^\s"'`]*api-version=(2022-10-01-preview|2023-11-15-preview)\b/i, status: "legacy-unsupported", replacement: "api-version=2025-11-01 (Analyze Text REST ref) or 2024-11-01 (model-lifecycle GA table; 2026-05-01 for Text PII)", basis: "legacy", source: LANG_ANALYZE_REST },
  { id: "text-analytics-v2", product: "Azure Language (Text Analytics)", re: /\/text\/analytics\/(v2\.0|v2\.1)(?=[\/"'`\s?]|$)/i, status: "legacy-unsupported", replacement: "/language/:analyze-text?api-version=2025-11-01 (or 2024-11-01)", basis: "legacy", source: LANG_LATEST },
  { id: "text-analytics-v3", product: "Azure Language (Text Analytics)", re: /\/text\/analytics\/(v3\.0|v3\.1)(?=[\/"'`\s?]|$)/i, status: "legacy", replacement: "/language/:analyze-text?api-version=2025-11-01 (or 2024-11-01; no retirement date published for this version)", basis: "learn", source: LANG_LATEST },
  { id: "luis", product: "LUIS", re: /(\/luis\/(?:prediction|api|v2\.0|v3\.0|authoring)\/|\.api\.cognitive\.microsoft\.com\/luis\/|\bluis\.ai\b)/i, status: "retired", date: "2026-03-31", replacement: "Conversational language understanding; import and adapt an existing export or rebuild from retained training assets. Do not call the retired LUIS Export API", basis: "learn", source: LANG_MIG, note: "The Bot Service LUIS page gives an earlier date (2025-10-01)." },
  { id: "qnamaker", product: "QnA Maker", re: /(\/qnamaker\/v[0-9.]+\/|\/qnamaker\/knowledgebases\/)/i, status: "retired", date: "2025-03-31", replacement: "Custom question answering (itself retiring 2029-03-31 per question-answering/overview) or Microsoft Foundry", basis: "learn", source: QNA },
  { id: "translator-v2", product: "Translator", re: /api\.microsofttranslator\.com\/v2\//i, status: "retired", date: "2021-05-24", replacement: "https://api.cognitive.microsofttranslator.com/translate with api-version=3.0 or 2026-06-06", basis: "learn", source: TRANSLATOR_V3 },
  { id: "translator-2025-10-01-preview", product: "Translator", re: /(?:microsofttranslator\.com\/translate|\/translator\/text\/translate)[^\s"'`]*api-version=(2025-10-01-preview)\b/i, status: "retiring", date: "90 days after 2026-06-06 GA", replacement: "api-version=2026-06-06", basis: "learn", source: TRANSLATOR_2026 },
  { id: "face-retired-attributes", product: "Face", re: /returnFaceAttributes=[^\s"'`&]*\b(emotion|gender)\b/i, status: "retired", replacement: "remove the attribute; emotion and gender are retired", basis: "learn", source: FACE_ATTR },
  { id: "face-limited-attributes", product: "Face", re: /returnFaceAttributes=[^\s"'`&]*\b(age|smile|facialHair|hair|makeup)\b/i, status: "limited-feature", replacement: "remove the attribute unless your use case was approved", basis: "learn", source: FACE_ATTR },
];

function usage() {
  return [
    "Usage: node scan-ai-api-versions.mjs --path <file-or-directory> [--max-files <n>]",
    "",
    "Scans local source/config/notebook files for retired or retiring Azure AI REST API versions (Document",
    "Intelligence, Content Understanding, Speech to text, Vision, Language, LUIS, QnA Maker, Translator v2) and",
    "retired Face attributes. Prints relative paths, line numbers and lifecycle entries, never line content.",
    `Lifecycle table checked ${CHECKED}; confirm dates on Learn before planning.`,
    "Exit codes: 0 = report written or --help, 1 = file/read error, 2 = usage/argument error.",
  ].join("\n");
}

function isCandidateFile(filePath, limits) {
  const ext = extname(filePath).toLowerCase();
  const base = filePath.split(sep).pop().toLowerCase();
  if (!TEXT_EXTENSIONS.has(ext) && !base.startsWith(".env") && base !== "dockerfile") {
    limits.skippedTypes += 1;
    const key = ext || "(none)";
    limits.skippedExtensions[key] = (limits.skippedExtensions[key] ?? 0) + 1;
    return false;
  }
  return true;
}

function readBoundedTextFile(filePath) {
  let fd;
  try {
    fd = openSync(filePath, OPEN_FLAGS);
    const st = fstatSync(fd);
    if (!st.isFile()) return { kind: "unreadable" };
    if (st.size > MAX_FILE_BYTES) return { kind: "tooLarge" };
    const buf = Buffer.alloc(MAX_FILE_BYTES + 1);
    let len = 0;
    while (len < buf.length) {
      const n = readSync(fd, buf, len, buf.length - len, null);
      if (n === 0) break;
      len += n;
    }
    if (len > MAX_FILE_BYTES) return { kind: "tooLarge" };
    return { kind: "ok", text: buf.subarray(0, len).toString("utf8") };
  } catch (err) {
    if (err?.code === "ELOOP") return { kind: "symlink" };
    return { kind: "unreadable" };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function* walk(root, rootStat, limits) {
  if (rootStat.isSymbolicLink()) { limits.symlinks += 1; return; }
  if (rootStat.isFile()) {
    if (isCandidateFile(root, limits)) yield root;
    return;
  }
  if (!rootStat.isDirectory()) return;
  const stack = [{ path: root, isDir: true }];
  while (stack.length) {
    const current = stack.pop();
    if (!current.isDir) {
      if (isCandidateFile(current.path, limits)) yield current.path;
      continue;
    }
    let entries;
    try { entries = readdirSync(current.path, { withFileTypes: true }); } catch { limits.unreadable += 1; continue; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      const fullPath = join(current.path, entry.name);
      if (entry.isSymbolicLink()) { limits.symlinks += 1; continue; }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name.toLowerCase())) {
          limits.skippedDirs += 1;
          if (limits.skippedDirectories.length < MAX_REPORTED_SKIPS) limits.skippedDirectories.push(relative(root, fullPath).split(sep).join("/"));
          continue;
        }
        stack.push({ path: fullPath, isDir: true });
      } else if (entry.isFile()) {
        stack.push({ path: fullPath, isDir: false });
      }
    }
  }
}

const STATUS_TEXT = {
  retired: "is retired",
  "legacy-unsupported": "is a legacy/unsupported version",
  retiring: "is retiring",
  legacy: "is a legacy version",
  "limited-feature": "is a Limited Access or retired feature",
};
function summaryOf(r) {
  const basis = r.basis === "learn" ? " per Learn" : "";
  const when = r.date ? ` (${r.date})` : "";
  const extra = r.note ? ` ${r.note}` : "";
  return `${r.product} ${STATUS_TEXT[r.status] ?? r.status}${when}${basis}. Move to: ${r.replacement}.${extra}`;
}

function topExtensions(counts) {
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10));
}

export function scanText(text, rules = RULES, limits) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.length > MAX_LINE_CHARS) {
      if (limits) limits.skippedLongLines += 1;
      continue;
    }
    for (const rule of rules) {
      const m = line.match(rule.re);
      if (m) hits.push({ line: i + 1, rule, version: (m[1] || m[2] || m[0]).replace(/^\//, "").slice(0, 60) });
    }
  }
  return hits;
}

export function scanPath(target, { maxFiles = DEFAULT_MAX_FILES } = {}) {
  const root = resolve(target);
  const st = lstatSync(root);
  const base = st.isDirectory() ? root : resolve(root, "..");
  const limits = { filesScanned: 0, skippedTypes: 0, skippedExtensions: Object.create(null), skippedDirs: 0, skippedDirectories: [], skippedLongLines: 0, nonTextFiles: 0, tooLarge: 0, unreadable: 0, symlinks: 0, truncated: false };
  const findings = [];
  let cappedBy;
  scan:
  for (const file of walk(root, st, limits)) {
    if (limits.filesScanned >= maxFiles) { cappedBy = "file_limit"; break; }
    const result = readBoundedTextFile(file);
    if (result.kind === "tooLarge") { limits.tooLarge += 1; continue; }
    if (result.kind === "symlink") { limits.symlinks += 1; continue; }
    if (result.kind !== "ok") { limits.unreadable += 1; continue; }
    const { text } = result;
    if (text.includes("\u0000")) { limits.nonTextFiles += 1; continue; }
    limits.filesScanned += 1;
    for (const hit of scanText(text, RULES, limits)) {
      if (findings.length >= MAX_FINDINGS) { cappedBy = "finding_limit"; break scan; }
      const r = hit.rule;
      findings.push({
        file: relative(base, file).split(sep).join("/") || file.split(sep).pop(),
        line: hit.line,
        product: r.product,
        rule: r.id,
        matched: hit.version,
        status: r.status,
        ...(r.date ? { date: r.date } : {}),
        replacement: r.replacement,
        basis: r.basis,
        source: r.source,
        ...(r.note ? { note: r.note } : {}),
        summary: summaryOf(r),
      });
    }
  }
  const counts = {};
  for (const f of findings) counts[f.status] = (counts[f.status] ?? 0) + 1;
  limits.truncated = cappedBy !== undefined;
  const incompleteReasons = [
    cappedBy,
    limits.filesScanned === 0 && "no_text_files_scanned",
    limits.skippedLongLines > 0 && "line_length_limit",
    limits.nonTextFiles > 0 && "non_text_files",
    limits.tooLarge > 0 && "file_size_limit",
    limits.unreadable > 0 && "unreadable_paths",
    limits.symlinks > 0 && "unfollowed_symlinks",
  ].filter(Boolean);
  const status = incompleteReasons.length ? "incomplete_scan"
    : findings.some((f) => f.status === "retired") ? "retired_versions_found"
      : findings.length ? "lifecycle_items_found" : "no_known_retired_versions";
  return {
    tool: "scan-ai-api-versions",
    schemaVersion: 1,
    lifecycleTableChecked: CHECKED,
    status,
    counts,
    scan: { ...limits, skippedExtensions: topExtensions(limits.skippedExtensions), incompleteReasons },
    findings,
    verify: "Review incompleteReasons, skippedDirectories and skippedExtensions before drawing conclusions. After migrating, rescan and verify that the original rule and version no longer match the migrated calls; the replacement can still have a lifecycle notice. Repeat a migrated call and verify the documented status and result.",
    limits: [
      "Pattern scan of literal URLs and query strings; versions built at runtime, SDK defaults and environment variables set elsewhere are not seen. A base URL is matched only when its version segment is a literal in one line.",
      "Skipped without scanning: dependency, VCS, cache and build-output directories (scan.skippedDirectories lists the first 20) and file types outside the text list (scan.skippedExtensions lists the top 10). Rescan a skipped path directly if it holds source.",
      "Confirm dates and current status on the linked Microsoft Learn page before planning a migration.",
    ],
  };
}

// Accept PowerShell-style -Path / -MaxFiles in flag positions only (never mutates option values).
const KNOWN_FLAGS = new Set(["--help", "--path", "--max-files"]);
const normalizeFlag = (a) => (/^-[A-Za-z][A-Za-z-]+$/.test(a) ? `--${a.slice(1).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()}` : a);
const isKnownFlag = (a) => a === "-h" || KNOWN_FLAGS.has(normalizeFlag(a));
function parseCli(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = normalizeFlag(argv[i]);
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--path") {
      if (!argv[i + 1] || isKnownFlag(argv[i + 1])) throw new Error("USAGE");
      opts.path = argv[++i];
    } else if (arg === "--max-files") {
      const n = Number(argv[i + 1]);
      if (!Number.isInteger(n) || n < 1 || n > 100000) throw new Error("USAGE");
      opts.maxFiles = n;
      i += 1;
    } else throw new Error("USAGE");
  }
  if (!opts.path) throw new Error("USAGE");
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
  try {
    const report = scanPath(opts.path, { maxFiles: opts.maxFiles });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (err) {
    const code = err?.code === "ENOENT" ? "PATH_NOT_FOUND" : err?.code || "READ_ERROR";
    process.stderr.write(`${JSON.stringify({ error: String(code) })}\n`);
    process.exit(1);
  }
}

try {
  if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
    main();
  }
} catch {
  // Imported as module
}
