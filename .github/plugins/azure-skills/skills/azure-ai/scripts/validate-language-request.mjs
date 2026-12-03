#!/usr/bin/env node
// Offline validator for Azure Language synchronous text analysis (`/language/:analyze-text`): checks a request body
// against the documented per-feature limits, or summarizes a response, including per-document errors returned
// inside a 200 response. Never prints document text or IDs (only positions and counts). Never contacts Azure.
// Exit codes: 0 = report written to stdout or --help, 1 = file/read/JSON error, 2 = usage/argument error.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readJsonFile } from "./json-file.mjs";

const MAX_JSON_BYTES = 64 * 1024 * 1024;
const MAX_REQUEST_BYTES = 1024 * 1024; // Learn: 1 MB maximum request size for preconfigured features.
const MAX_TEXT_ELEMENTS = 5120; // Learn: synchronous features, measured by StringInfo.LengthInTextElements.
// Learn data limits (synchronous, documents per request), checked 2026-11-29.
export const DOCUMENT_LIMITS = {
  LanguageDetection: 1000,
  SentimentAnalysis: 10,
  KeyPhraseExtraction: 10,
  EntityRecognition: 5,
  PiiEntityRecognition: 5,
  EntityLinking: 5,
};
const SAFE_CODE = /^[A-Za-z0-9._-]{1,80}$/;
const ERROR_HINTS = {
  UnsupportedLanguageCode: "the language code is not supported for this feature; check the feature's language support list or let language detection run first.",
  InvalidDocument: "the document was not processed, for example it was empty or longer than 5,120 text elements.",
  InvalidDocumentBatch: "the request had more documents than this feature accepts per synchronous request.",
  PayloadTooLarge: "the request body was larger than 1 MB.",
  MissingInputRecords: "the request had no documents.",
  InvalidRequestBodyFormat: "the body does not match the analyze-text schema, for example an unknown kind or a field the feature does not accept.",
  ModelVersionIncorrect: "the modelVersion is not available; omit it to use the latest model.",
};

function usage() {
  return [
    "Usage: node validate-language-request.mjs --request <analyze-text-body.json>",
    "       node validate-language-request.mjs --response <analyze-text-response.json>",
    "",
    "Checks an Azure Language synchronous analyze-text request against Learn's per-feature limits, or summarizes",
    "a response, including per-document errors inside a 200 response. Prints positions and counts, never text or IDs.",
    "Exit codes: 0 = report written or --help, 1 = file/read/JSON error, 2 = usage/argument error.",
  ].join("\n");
}

const segmenter = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined;
export function textElements(text) {
  if (!segmenter) return [...text].length;
  let n = 0;
  for (const _ of segmenter.segment(text)) n += 1;
  return n;
}

const statusOf = (findings) => (findings.some((f) => f.severity === "error") ? "failed_preflight" : findings.some((f) => f.severity === "warning") ? "passed_with_warnings" : "passed_local_checks");

export function validateRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("INVALID_REQUEST_JSON");
  const findings = [];
  const add = (code, severity, basis, detail) => findings.push({ code, severity, basis, detail });
  const kind = typeof body.kind === "string" ? body.kind : undefined;
  const docs = Array.isArray(body.analysisInput?.documents) ? body.analysisInput.documents : undefined;
  const limit = kind && Object.hasOwn(DOCUMENT_LIMITS, kind) ? DOCUMENT_LIMITS[kind] : undefined;
  const bytes = Buffer.byteLength(JSON.stringify(body), "utf8");

  if (!kind) add("KIND_MISSING", "error", "learn", "kind is required (for example SentimentAnalysis).");
  else if (limit === undefined) add("KIND_NOT_CHECKED", "warning", "tool", "No synchronous document limit is recorded here for this kind; check the Learn data limits page.");
  if (!docs) add("DOCUMENTS_MISSING", "error", "learn", "analysisInput.documents is required.");
  else if (docs.length === 0) add("NO_DOCUMENTS", "warning", "diagnostic", "analysisInput.documents is empty; requests with no documents are typically rejected with 400 MissingInputRecords.");
  if (docs && limit !== undefined && docs.length > limit)
    add("TOO_MANY_DOCUMENTS", "error", "learn", `${docs.length} documents for ${kind}; the synchronous limit is ${limit} per request (HTTP 400 / InvalidDocumentBatch). Split into batches of ${limit}.`);
  if (bytes > MAX_REQUEST_BYTES)
    add("REQUEST_TOO_LARGE", "error", "learn", `The request body is ${bytes} bytes; the maximum is 1 MB (HTTP 413 PayloadTooLarge).`);

  const perDoc = { total: docs?.length ?? 0, overTextElementLimit: [], empty: [], duplicateIdPositions: [], missingId: [] };
  if (docs) {
    const seen = new Map();
    docs.forEach((d, i) => {
      const pos = i + 1;
      const text = typeof d?.text === "string" ? d.text : "";
      if (!text) perDoc.empty.push(pos);
      else if (textElements(text) > MAX_TEXT_ELEMENTS) perDoc.overTextElementLimit.push(pos);
      const id = typeof d?.id === "string" || typeof d?.id === "number" ? String(d.id) : undefined;
      if (!id) perDoc.missingId.push(pos);
      else if (seen.has(id)) perDoc.duplicateIdPositions.push(pos);
      else seen.set(id, pos);
    });
  }
  const cap = (arr) => arr.slice(0, 50);
  if (perDoc.overTextElementLimit.length)
    add("DOCUMENT_TOO_LONG", "error", "learn", `Document positions ${cap(perDoc.overTextElementLimit).join(", ")} exceed 5,120 text elements. Per Learn, synchronous calls skip oversized documents and return an InvalidDocument error in results.errors inside an HTTP 200 response while processing the remaining documents.`);
  if (perDoc.empty.length)
    add("DOCUMENT_EMPTY", "warning", "diagnostic", `Document positions ${cap(perDoc.empty).join(", ")} have empty text, which typically produces an InvalidDocument entry in results.errors.`);
  if (perDoc.duplicateIdPositions.length)
    add("DUPLICATE_DOCUMENT_ID", "warning", "diagnostic", `Document positions ${cap(perDoc.duplicateIdPositions).join(", ")} reuse an earlier id; duplicate IDs typically cause the whole request to fail with 400 InvalidDocument.`);
  if (perDoc.missingId.length)
    add("DOCUMENT_ID_MISSING", "warning", "learn", `Document positions ${cap(perDoc.missingId).join(", ")} have no id.`);

  return {
    tool: "validate-language-request",
    mode: "request",
    status: statusOf(findings),
    request: {
      kind: kind && SAFE_CODE.test(kind) ? kind : kind ? "(unrecognized)" : "missing",
      documents: perDoc.total,
      documentLimit: limit ?? "not-recorded",
      requestBytes: bytes,
      overTextElementLimit: perDoc.overTextElementLimit.length,
      empty: perDoc.empty.length,
    },
    findings,
    verify: "After fixing the documents, resend and expect HTTP 200, the expected document count in results.documents, and an empty results.errors. Rerun with --response and expect all_documents_succeeded.",
    limits: ["Synchronous analyze-text limits only; asynchronous jobs and conversation APIs have different limits.", "Language support per feature is not checked here.", "Request bytes estimate the compact UTF-8 JSON serialization, not the exact HTTP payload."],
  };
}

export function summarizeResponse(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("INVALID_RESPONSE_JSON");
  const findings = [];
  const add = (code, severity, basis, detail) => findings.push({ code, severity, basis, detail });
  const topError = body.error;
  if (topError && typeof topError === "object" && !Array.isArray(topError)) {
    const inner = topError.innererror?.code ?? topError.innerError?.code;
    const code = SAFE_CODE.test(String(inner ?? "")) ? String(inner) : SAFE_CODE.test(String(topError.code ?? "")) ? String(topError.code) : "unknown";
    add("REQUEST_REJECTED", "error", "tool", `The whole request was rejected (${code})${ERROR_HINTS[code] ? `: ${ERROR_HINTS[code]}` : "."}`);
    return { tool: "validate-language-request", mode: "response", status: "request_rejected", response: { errorCode: code }, findings };
  }
  const results = body.results;
  const isDocumentResult = (entry) => typeof entry?.id === "string" && entry.id.length > 0;
  if (!Array.isArray(results?.documents) || !Array.isArray(results.errors)
      || results.documents.length + results.errors.length === 0
      || !results.documents.every(isDocumentResult)
      || !results.errors.every((entry) => isDocumentResult(entry) && typeof entry.error?.code === "string")) {
    add("UNRECOGNIZED_RESPONSE_SHAPE", "warning", "tool", "Expected a synchronous analyze-text response with results.documents and results.errors arrays and at least one valid entry. No document outcome can be verified.");
    return { tool: "validate-language-request", mode: "response", status: "unknown", findings };
  }
  const { documents, errors } = results;
  const byCode = Object.create(null);
  for (const e of errors) {
    const inner = e?.error?.innererror?.code ?? e?.error?.innerError?.code ?? e?.error?.code;
    const code = SAFE_CODE.test(String(inner ?? "")) ? String(inner) : "unknown";
    byCode[code] = (byCode[code] ?? 0) + 1;
  }
  const warnings = Object.create(null);
  for (const d of documents) for (const w of Array.isArray(d?.warnings) ? d.warnings : []) {
    const code = SAFE_CODE.test(String(w?.code ?? "")) ? String(w.code) : "unknown";
    warnings[code] = (warnings[code] ?? 0) + 1;
  }
  if (errors.length) {
    add("DOCUMENTS_FAILED_INSIDE_200", "warning", "learn", `${errors.length} document(s) failed although the response is a success: synchronous analysis returns per-document failures in results.errors. Fix them and resend until results.errors is empty.`);
    for (const [code, n] of Object.entries(byCode)) {
      if (ERROR_HINTS[code]) add(`DOCUMENT_ERROR_${code}`, "info", "diagnostic", `${n} document(s): ${ERROR_HINTS[code]}`);
    }
  }
  if (Object.keys(warnings).length) add("DOCUMENT_WARNINGS", "info", "learn", `Per-document warnings: ${Object.entries(warnings).map(([c, n]) => `${c} x${n}`).join(", ")}.`);
  return {
    tool: "validate-language-request",
    mode: "response",
    status: errors.length ? "documents_failed" : "all_documents_succeeded",
    response: {
      kind: typeof body.kind === "string" && SAFE_CODE.test(body.kind) ? body.kind : "unknown",
      succeededDocuments: documents.length,
      failedDocuments: errors.length,
      failedByCode: byCode,
      ...(typeof results.modelVersion === "string" && SAFE_CODE.test(results.modelVersion) ? { modelVersion: results.modelVersion } : {}),
    },
    findings,
    verify: "Use the IDs in your local response to find the failed inputs. After resending, verify the expected document count and status all_documents_succeeded; HTTP 200 alone does not prove every document succeeded.",
  };
}

// Accept PowerShell-style -Request / -Response in flag positions only (never mutates option values).
const KNOWN_FLAGS = new Set(["--help", "--request", "--response"]);
const normalizeFlag = (a) => (/^-[A-Za-z][A-Za-z-]+$/.test(a) ? `--${a.slice(1).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()}` : a);
const isKnownFlag = (a) => a === "-h" || KNOWN_FLAGS.has(normalizeFlag(a));
function parseCli(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = normalizeFlag(argv[i]);
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--request" || arg === "--response") {
      if (!argv[i + 1] || isKnownFlag(argv[i + 1]) || opts.file) throw new Error("USAGE");
      opts.mode = arg.slice(2);
      opts.file = resolve(argv[++i]);
    } else throw new Error("USAGE");
  }
  if (!opts.file) throw new Error("USAGE");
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
    const body = readJsonFile(opts.file, MAX_JSON_BYTES);
    const report = opts.mode === "request" ? validateRequest(body) : summarizeResponse(body);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (err) {
    const code = err instanceof SyntaxError
      ? "INVALID_JSON"
      : (err?.code || (typeof err?.message === "string" && /^[A-Z0-9_]+$/.test(err.message) ? err.message : "READ_ERROR"));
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
