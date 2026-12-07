#!/usr/bin/env node
// Local allowlist inspector for Azure Speech audio containers and batch status/files JSON.
// Exit codes: 0 = report written to stdout or --help, 1 = file/read/size/JSON error, 2 = usage/argument error.
import { realpathSync } from "node:fs";
import { open } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeJsonText } from "./json-file.mjs";

const FAST_MAX_BYTES = 500 * 1024 * 1024;
const FAST_MAX_SECONDS = 5 * 3600;
const BATCH_MAX_BYTES = 1024 * 1024 * 1024;
const MAX_JSON_BYTES = 32 * 1024 * 1024;
const MODES = new Set([
  "realtime-sdk",
  "fast-transcription",
  "batch-transcription",
  "batch-transcription-files",
  "batch-transcription-request",
  "batch-transcription-lookup",
  "batch-synthesis-job",
]);
const JSON_MODES = new Set(["batch-transcription-files", "batch-transcription-request", "batch-transcription-lookup", "batch-synthesis-job"]);
const WAV_TAGS = new Map([
  [0x0001, "pcm"],
  [0x0003, "ieee_float"],
  [0x0006, "alaw"],
  [0x0007, "mulaw"],
  [0x0055, "mp3"],
  [0xfffe, "extensible"],
]);
// Bytes 2..16 of KSDATAFORMAT_SUBTYPE_WAVEFORMATEX: 00000000-0000-0010-8000-00AA00389B71 (after 2-byte LE tag).
const KS_WAVEFORMATEX_GUID_TAIL = Buffer.from([
  0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
]);
const SAFE_CODE = /^[A-Za-z0-9._:-]{1,80}$/;

function usage() {
  return [
    "Usage: node inspect-speech-audio.mjs --file <audio-or-json-path> [--mode realtime-sdk|fast-transcription|batch-transcription|batch-transcription-files|batch-transcription-request|batch-transcription-lookup|batch-synthesis-job]",
    "       [--storage-account <name> --storage-container <name>] (batch-transcription-files only)",
    "",
    "Inspects local audio headers or Speech batch request/status/files/report JSON offline without emitting audio,",
    "transcript content, URLs or SAS values. batch-transcription-request reads the submit body you send;",
    "batch-transcription-lookup reads {status, path, body, facts} for a failed GET. The storage flags compare",
    "transcription result URLs, not report URLs or blob contents, with the expected account and container.",
    "Exit codes: 0 = report written or --help, 1 = file/read/size/JSON error, 2 = usage/argument error.",
  ].join("\n");
}

async function readSlice(handle, offset, length) {
  const buffer = Buffer.alloc(Math.max(0, length));
  if (buffer.length === 0) return buffer;
  const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
  return buffer.subarray(0, bytesRead);
}

const MAX_WAV_CHUNKS = 4096;

async function parseWav(handle, byteLength) {
  if (byteLength < 12) return { container: "unrecognized" };
  let offset = 12;
  let fmt;
  let dataOffset;
  let declaredDataBytes;
  let chunksSeen = 0;

  // Walk chunk headers across the whole file (8 bytes each) so large LIST/JUNK/bext chunks before
  // "data" are skipped instead of hiding the data chunk.
  while (offset + 8 <= byteLength && chunksSeen < MAX_WAV_CHUNKS) {
    chunksSeen += 1;
    const header = await readSlice(handle, offset, 8);
    if (header.length < 8) break;
    const id = header.toString("ascii", 0, 4);
    const chunkSize = header.readUInt32LE(4);
    const bodyStart = offset + 8;
    if (id === "fmt " && chunkSize >= 16) {
      const body = await readSlice(handle, bodyStart, Math.min(chunkSize, 64));
      if (body.length >= 16) {
        const formatTag = body.readUInt16LE(0);
        let codec;
        if (formatTag === 0xfffe) {
          const validExtensible =
            chunkSize >= 40 &&
            body.length >= 40 &&
            body.readUInt16LE(16) >= 22 &&
            body.subarray(26, 40).equals(KS_WAVEFORMATEX_GUID_TAIL);
          if (validExtensible) {
            const subFormatTag = body.readUInt16LE(24);
            codec = subFormatTag !== 0xfffe
              ? (WAV_TAGS.get(subFormatTag) ?? `extensible_tag_${subFormatTag}`)
              : "extensible_unknown";
          } else {
            codec = "extensible_unknown";
          }
        } else {
          codec = WAV_TAGS.get(formatTag) ?? `tag_${formatTag}`;
        }
        fmt = {
          formatTag,
          codec,
          isExtensible: formatTag === 0xfffe,
          channels: body.readUInt16LE(2),
          sampleRate: body.readUInt32LE(4),
          byteRate: body.readUInt32LE(8),
          blockAlign: body.readUInt16LE(12),
          bitsPerSample: body.readUInt16LE(14),
        };
      }
    } else if (id === "data") {
      dataOffset = bodyStart;
      declaredDataBytes = chunkSize;
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  const chunkScanIncomplete = dataOffset === undefined && offset + 8 <= byteLength && chunksSeen >= MAX_WAV_CHUNKS;

  let actualRemainingBytes;
  let truncated = false;
  let rawDurationSeconds;
  let durationSeconds;
  let sampledZeroSilence;
  if (dataOffset !== undefined && declaredDataBytes !== undefined) {
    actualRemainingBytes = Math.max(0, byteLength - dataOffset);
    truncated = declaredDataBytes !== 0xffffffff && actualRemainingBytes < declaredDataBytes;
    const effectiveBytes = Math.min(declaredDataBytes, actualRemainingBytes);
    if (fmt && fmt.byteRate > 0) {
      rawDurationSeconds = effectiveBytes / fmt.byteRate;
      durationSeconds = Number(rawDurationSeconds.toFixed(3));
    }
    if (fmt && fmt.codec === "pcm" && effectiveBytes > 0) {
      const sampleLen = Math.min(effectiveBytes, 64 * 1024);
      const pcmWindow = await readSlice(handle, dataOffset, sampleLen);
      if (fmt.bitsPerSample === 8) {
        sampledZeroSilence = pcmWindow.length > 0 && pcmWindow.every((b) => b === 0x80);
      } else if (fmt.bitsPerSample >= 16 && fmt.bitsPerSample % 8 === 0) {
        sampledZeroSilence = pcmWindow.length > 0 && pcmWindow.every((b) => b === 0x00);
      }
    }
  }

  return {
    container: "wav",
    ...(chunkScanIncomplete ? { chunkScanIncomplete: true } : {}),
    ...(rawDurationSeconds !== undefined ? { _rawDurationSeconds: rawDurationSeconds } : {}),
    ...(fmt ? { wavFormat: fmt } : {}),
    ...(declaredDataBytes !== undefined
      ? {
          dataChunk: {
            declaredBytes: declaredDataBytes,
            availableBytes: actualRemainingBytes,
            truncated,
            ...(durationSeconds !== undefined ? { estimatedDurationSeconds: durationSeconds } : {}),
            ...(sampledZeroSilence !== undefined ? { firstWindowAllZero: sampledZeroSilence } : {}),
          },
        }
      : {}),
  };
}

async function detectAudioContainer(handle, byteLength) {
  if (byteLength === 0) return { container: "empty" };
  const head = await readSlice(handle, 0, Math.min(byteLength, 4096));
  if (head.length >= 12 && head.toString("ascii", 0, 4) === "RIFF" && head.toString("ascii", 8, 12) === "WAVE") {
    return parseWav(handle, byteLength);
  }
  if (head.length >= 4 && head.toString("ascii", 0, 4) === "fLaC") return { container: "flac" };
  if (head.length >= 4 && head.toString("ascii", 0, 4) === "OggS") return { container: "ogg" };
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    return { container: "webm_or_matroska" };
  }
  if (head.length >= 12 && head.toString("ascii", 4, 8) === "ftyp") return { container: "mp4_or_m4a" };
  if (head.length >= 5 && head.toString("ascii", 0, 5) === "#!AMR") return { container: "amr" };
  if (
    (head.length >= 3 && head.toString("ascii", 0, 3) === "ID3") ||
    (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0)
  ) {
    return { container: "mp3" };
  }
  return { container: "unrecognized" };
}

// Common per-file errorKind hints seen in batch transcription reports.
const ERROR_KIND_HINTS = {
  DownloadRecordingsUrisAuthenticationError: "check whether the service could authenticate to the audio URL, including SAS expiration, permissions and storage firewall rules.",
  RecordingsUriNotFound: "check whether the source blob still exists and the path is correct.",
};
const PROPERTY_LEVEL_FIELDS = ["destinationContainerUrl", "timeToLiveHours", "timeToLive", "diarizationEnabled", "diarization", "wordLevelTimestampsEnabled", "displayFormWordLevelTimestampsEnabled", "punctuationMode", "profanityFilterMode", "channels", "languageIdentification"];
const HOUR_MS = 3600 * 1000;

// Reads only scheme and the SAS parameters se/sp/si/sig. URLs, hosts and signatures are never returned.
function sasSummary(value, now) {
  let u;
  try { u = new URL(value); } catch { return { parsed: false }; }
  const p = u.searchParams;
  const hasExplicitPermissions = p.has("sp");
  const sp = p.get("sp") ?? "";
  const expiry = p.has("se") ? Date.parse(p.get("se")) : Number.NaN;
  return {
    parsed: true,
    https: u.protocol === "https:",
    hasSas: p.has("sig"),
    storedPolicy: p.has("si"),
    hasExplicitPermissions,
    permissions: /^[a-z]{1,20}$/.test(sp) ? sp : "",
    hoursLeft: Number.isFinite(expiry) ? Math.round(((expiry - now) / HOUR_MS) * 10) / 10 : undefined,
  };
}

function statusOf(findings) {
  return findings.some((f) => f.severity === "error")
    ? "failed_preflight"
    : findings.some((f) => f.severity === "warning") ? "passed_with_warnings" : "passed_local_checks";
}

// Batch transcription submit body (api-version 2024-11-15 or later).
export function inspectBatchRequest(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("INVALID_BATCH_JSON");
  const findings = [];
  const add = (code, severity, basis, detail) => findings.push({ code, severity, basis, detail });
  const props = raw.properties && typeof raw.properties === "object" && !Array.isArray(raw.properties) ? raw.properties : undefined;
  const dest = props?.destinationContainerUrl;
  const hasPropertiesDest = typeof dest === "string" && dest.trim().length > 0;

  if (typeof raw.locale !== "string" || !raw.locale) add("LOCALE_MISSING", "error", "learn", "locale is required at the root of the submit body.");
  if (typeof raw.displayName !== "string" || !raw.displayName.trim()) add("DISPLAY_NAME_MISSING", "error", "learn", "displayName is required at the root of the submit body.");
  if (raw.destinationContainerUrl !== undefined) {
    add("DESTINATION_AT_ROOT_IGNORED", "warning", "learn", hasPropertiesDest
      ? "destinationContainerUrl is also set at the root of the body. The root-level field is ignored while properties.destinationContainerUrl controls the output destination; remove the unused root field."
      : "destinationContainerUrl is at the root of the body. Learn: it belongs inside properties; at the root it is ignored and results go to Microsoft-managed storage. Move it into properties.");
  }
  const misplaced = PROPERTY_LEVEL_FIELDS.filter((k) => k !== "destinationContainerUrl" && raw[k] !== undefined);
  if (misplaced.length) add("PROPERTY_AT_ROOT", "warning", "learn", `These fields belong inside properties and are ignored or rejected at the root: ${misplaced.join(", ")}.`);

  const ttl = props?.timeToLiveHours;
  if (ttl === undefined) add("TTL_MISSING", "error", "learn", "properties.timeToLiveHours is required (6 to 744 hours); omitting it fails submit with 400 InvalidPayload. The transcription is kept for that period after completion and results in Microsoft-managed storage are deleted with the job (Learn); verify retention for blobs in your own destination container directly.");
  else if (!Number.isInteger(ttl) || ttl < 6 || ttl > 744) add("TTL_OUT_OF_RANGE", "error", "learn", "properties.timeToLiveHours must be an integer from 6 to 744 (31 days); values outside this range fail submit with 400 InvalidPayload.");
  if (props?.timeToLive !== undefined) add("OLD_TTL_PROPERTY", "warning", "learn", "timeToLive is the retired v3.x property; api-version 2024-11-15 and later use properties.timeToLiveHours.");

  const urls = Array.isArray(raw.contentUrls) ? raw.contentUrls : undefined;
  const container = typeof raw.contentContainerUrl === "string" ? raw.contentContainerUrl : undefined;
  if (!urls?.length && !container) add("CONTENT_SOURCE_MISSING", "error", "learn", "Provide a nonempty contentUrls array or contentContainerUrl at the root of the body.");
  if (urls && container) add("CONTENT_SOURCE_BOTH", "warning", "learn", "Both contentUrls and contentContainerUrl are set; use one source.");
  if (urls && urls.length > 1000) add("TOO_MANY_CONTENT_URLS", "error", "learn", `contentUrls has ${urls.length} entries; up to 1000 are allowed.`);

  const sources = [...(urls ?? []).map((u) => ({ u, container: false })), ...(container ? [{ u: container, container: true }] : [])];
  const sourceSummary = { total: sources.length, withSas: 0, withoutSas: 0, unparsed: 0, expired: 0, expiresWithin24h: 0, missingRead: 0, containerMissingList: 0, storedPolicyPermissionsUnverified: 0 };
  for (const { u, container: isContainer } of sources) {
    const s = sasSummary(u, now);
    if (!s.parsed) { sourceSummary.unparsed += 1; continue; }
    if (s.hasSas) sourceSummary.withSas += 1; else sourceSummary.withoutSas += 1;
    if (s.hasSas && s.storedPolicy && !s.hasExplicitPermissions) {
      sourceSummary.storedPolicyPermissionsUnverified += 1;
    } else {
      if (s.hasSas && !s.permissions.includes("r")) sourceSummary.missingRead += 1;
      if (s.hasSas && isContainer && !s.permissions.includes("l")) sourceSummary.containerMissingList += 1;
    }
    if (s.hoursLeft !== undefined && s.hoursLeft <= 0) sourceSummary.expired += 1;
    else if (s.hoursLeft !== undefined && s.hoursLeft < 24) sourceSummary.expiresWithin24h += 1;
  }
  if (sourceSummary.unparsed) add("SOURCE_URL_UNPARSED", "warning", "tool", `${sourceSummary.unparsed} source URL(s) could not be parsed.`);
  if (sourceSummary.expired) add("SOURCE_SAS_EXPIRED", "warning", "diagnostic", `${sourceSummary.expired} source SAS URL(s) are already expired; expired source URLs typically fail with DownloadRecordingsUrisAuthenticationError (or job Failed / InvalidUri).`);
  if (sourceSummary.expiresWithin24h) add("SOURCE_SAS_SHORT_LIFETIME", "warning", "learn", `${sourceSummary.expiresWithin24h} source SAS URL(s) expire within 24 hours. Learn: at peak hours a job can take up to 30 minutes to start and up to 24 hours to complete, so a short SAS can expire before the file is read.`);
  if (sourceSummary.missingRead) add("SOURCE_SAS_NO_READ", "warning", "learn", `${sourceSummary.missingRead} source SAS URL(s) lack read (r) permission.`);
  if (sourceSummary.containerMissingList) add("CONTAINER_SAS_NO_LIST", "warning", "learn", "contentContainerUrl SAS needs read (r) and list (l) permissions.");
  if (sourceSummary.storedPolicyPermissionsUnverified) add("SOURCE_SAS_STORED_POLICY_UNVERIFIED", "warning", "learn", `${sourceSummary.storedPolicyPermissionsUnverified} source SAS URL(s) use a stored access policy (si=) without explicit sp permissions; inspect the stored access policy in Azure Storage to confirm it grants read (r) (and list (l) for contentContainerUrl) with sufficient expiry.`);
  if (sourceSummary.withoutSas) add("SOURCE_WITHOUT_SAS", "info", "learn", `${sourceSummary.withoutSas} source URL(s) carry no SAS. A directly accessible public audio URL can work without a SAS. For private Blob sources, check the trusted Azure services setup with the Speech resource's system-assigned identity, Storage Blob Data Reader and the resource-instance rule.`);

  const destination = hasPropertiesDest
    ? (raw.destinationContainerUrl !== undefined ? "both" : "properties")
    : raw.destinationContainerUrl !== undefined ? "root" : dest !== undefined ? "properties" : "none";
  if (typeof dest === "string") {
    const d = sasSummary(dest, now);
    if (!d.parsed) add("DESTINATION_UNPARSED", "warning", "tool", "properties.destinationContainerUrl could not be parsed.");
    else {
      if (!d.hasSas) add("DESTINATION_NEEDS_AD_HOC_SAS", "warning", "learn", "destinationContainerUrl supports only an ad hoc SAS URI; trusted Azure services are not supported for it (use bring-your-own-storage instead).");
      if (d.storedPolicy) add("DESTINATION_STORED_POLICY_SAS", "warning", "learn", "destinationContainerUrl does not support access-policy-based SAS (si=).");
      if (d.hasSas && !d.permissions.includes("w")) add("DESTINATION_SAS_NO_WRITE", "error", "learn", "Learn requires a writable destination container; a destination SAS without write (w) fails submit with 400 InvalidPayload (missing Write permission).");
      if (d.hoursLeft !== undefined && d.hoursLeft < 24) add("DESTINATION_SAS_SHORT_LIFETIME", "warning", "learn", "The destination SAS expires within 24 hours; jobs can take up to 24 hours to complete at peak.");
    }
    add("DESTINATION_STORAGE_FIREWALL", "info", "learn", "Learn: the destination storage account must allow all external traffic.");
  } else if (destination === "none") {
    add("RESULTS_IN_MICROSOFT_STORAGE", "info", "learn", "No destination container: results are stored by the service and deleted with the transcription when timeToLiveHours passes or the job is deleted. Download them before then.");
  }
  if (raw.model !== undefined && raw.model !== null) {
    add("MODEL_EXPIRY_CHECK", "info", "learn", "A model is set. If its transcriptionDateTime has passed, submit fails (400 ModelDeprecated). Check deprecationDates with GET /speechtotext/models/{id} (or models/base/{id}), or omit model to use the latest base model.");
    if (props?.languageIdentification !== undefined) {
      add("LANGUAGE_ID_WITH_CUSTOM_MODEL", "warning", "learn", "Learn: batch transcription only supports languageIdentification for default base models; specifying both languageIdentification and a custom model falls back to base models.");
    }
  }

  return {
    mode: "batch-transcription-request",
    status: statusOf(findings),
    batchTranscriptionRequest: {
      locale: typeof raw.locale === "string" && raw.locale ? "present" : "missing",
      displayName: typeof raw.displayName === "string" && raw.displayName.trim() ? "present" : "missing",
      contentSource: urls && container ? "both" : urls ? "contentUrls" : container ? "contentContainerUrl" : "none",
      sources: sourceSummary,
      destination,
      timeToLiveHours: Number.isInteger(ttl) ? ttl : ttl === undefined ? "missing" : "invalid",
      model: raw.model !== undefined && raw.model !== null ? "present" : "absent",
    },
    findings,
    verify: "Submit and expect 201 Created. For a Succeeded job with a configured destination, collect all pages of GET .../transcriptions/{id}/files and rerun in batch-transcription-files mode with --storage-account and --storage-container. Require resultDestination.status=verified, which is judged from the contentUrl of each Transcription entry (not the report URL); an empty, partial or unparseable list cannot confirm the destination. Then confirm the blobs exist in your container.",
  };
}

// A failed GET on a batch transcription: {status, path, body, facts{createdOnThisResource, deletedByCaller,
// reachedTerminalState, timeToLiveElapsed}} where each fact is true, false or null (unknown). Paths and IDs are not echoed.
export function inspectBatchLookup(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("INVALID_BATCH_JSON");
  const findings = [];
  const add = (code, severity, basis, detail) => findings.push({ code, severity, basis, detail });
  const status = Number(raw.status);
  let path = "";
  let query = "";
  if (typeof raw.path === "string") {
    try {
      const u = new URL(raw.path, "https://placeholder.invalid");
      path = u.pathname;
      query = u.search;
    } catch {
      path = "";
    }
  }
  const err = raw.body?.error ?? raw.body ?? {};
  const code = typeof err.code === "string" || typeof err.code === "number" ? String(err.code) : "";
  const message = typeof err.message === "string" ? err.message : "";
  const facts = raw.facts && typeof raw.facts === "object" ? raw.facts : {};
  const fact = (k) => (facts[k] === true ? true : facts[k] === false ? false : null);
  let classification = "other";
  let steps;

  if (status === 404 && (code === "404" || /resource not found/i.test(message))) {
    classification = "route-miss";
    add("ROUTE_MISS", "warning", "diagnostic", "The gateway matched no operation (body code \"404\", Resource not found): the path, method or api-version is wrong, not the transcription ID.");
    if (/\/speechtotext\/(?:v[^/]+\/)?transcription\//i.test(path)) add("SINGULAR_ROUTE", "warning", "learn", "Use /speechtotext/transcriptions/{id} (plural).");
    if (/^\/speechtotext\//i.test(path) && !/^\/speechtotext\/v\d/i.test(path) && !/(?:^|[?&])api-version=/i.test(query)) add("API_VERSION_MISSING", "warning", "learn", "Add ?api-version=2025-10-15.");
    if (/^\/(stt|tts)\/speechtotext\//i.test(path)) add("SERVICE_PREFIX_ON_REST_PATH", "warning", "learn", "Remove the /stt or /tts prefix; batch paths only change the host on a custom domain.");
  } else if (status === 404 && /^notfound$/i.test(code)) {
    classification = "entity-not-found";
    const resource = fact("createdOnThisResource");
    const deleted = fact("deletedByCaller");
    const terminal = fact("reachedTerminalState");
    const ttl = fact("timeToLiveElapsed");
    const state = (v, establishedWhen) => (v === null ? "unknown" : v === establishedWhen ? "established" : "contradicted");
    steps = [
      { step: "different-resource-region-or-key", state: state(resource, false), question: "Was the transcription created on this same resource, region and key?" },
      { step: "deleted-by-caller", state: state(deleted, true), question: "Did your code or a cleanup job call DELETE on this ID before the lookup?" },
    ];
    const othersRuledOut = resource === true && deleted === false && terminal === true;
    steps.push({ step: "time-to-live-elapsed", state: ttl === false || terminal === false ? "contradicted" : ttl === true && othersRuledOut ? "established" : "unknown", question: "Had the job reached Succeeded or Failed and had timeToLiveHours passed since completion? Only conclude this after the causes above are ruled out (jobs still queued or Running remain retrievable)." });
    const first = steps.find((s) => s.state === "established");
    add("ENTITY_NOT_FOUND", "warning", "diagnostic", first
      ? `The route is valid but this resource has no transcription with that ID. Most likely cause from your facts: ${first.step}.`
      : "The route is valid but this resource has no transcription with that ID. Check, in order: created on another resource, region or key (or a wrong/truncated ID); deleted by your code. Conclude that time to live elapsed only after those are ruled out and only for a job that reached Succeeded or Failed (queued or Running jobs remain retrievable).");
  } else if (status === 401 && /wrong api endpoint|invalid subscription key/i.test(message)) {
    classification = "auth-or-endpoint-error";
    add("AUTH_OR_ENDPOINT_ERROR", "warning", "diagnostic", "This generic 401 does not distinguish between an invalid or rotated subscription key, a key sent to the wrong resource or region endpoint, and a resource with disableLocalAuth: true. Check the credential, verify the endpoint belongs to the creating resource, and inspect properties.disableLocalAuth (use Microsoft Entra ID authentication when local auth is disabled).");
  } else if (status === 400 && /use api version/i.test(message)) {
    classification = "api-version-mismatch";
    add("API_VERSION_MISMATCH", "warning", "diagnostic", "The transcription was created with a newer api-version; read it with the api-version named in the message.");
  } else {
    add("NOT_A_KNOWN_LOOKUP_FAILURE", "info", "tool", "No lookup rule matched this status and body.");
  }
  return {
    mode: "batch-transcription-lookup",
    status: statusOf(findings),
    batchTranscriptionLookup: { httpStatus: Number.isFinite(status) ? status : "unknown", errorCode: SAFE_CODE.test(code) ? code : "unknown", classification, ...(steps ? { steps } : {}) },
    findings,
    verify: classification === "route-miss"
      ? "Repeat the GET as /speechtotext/transcriptions/{id}?api-version=2025-10-15 and expect 200, or 404 NotFound if the ID itself is missing."
      : classification === "entity-not-found"
        ? "Repeat the GET with the endpoint and key of the resource that created the job and expect 200; if it is still NotFound, check your job records for a DELETE or the completion time plus timeToLiveHours."
        : classification === "auth-or-endpoint-error"
          ? "Verify the key, the creating resource's endpoint and disableLocalAuth (switch to Microsoft Entra ID if local auth is disabled), then repeat the GET and expect 200."
          : "Repeat the GET after the change and expect 200.",
  };
}

function isBlobContainerName(name) {
  return typeof name === "string" && !name.includes("--")
    && /^(?:[a-z0-9][a-z0-9-]{1,61}[a-z0-9]|\$(?:root|web|logs))$/.test(name);
}

function blobLocation(value) {
  try {
    const url = new URL(value);
    const host = /^([a-z0-9]{3,24})\.blob\.core\.(?:windows\.net|usgovcloudapi\.net|chinacloudapi\.cn)$/.exec(url.hostname);
    const [, encodedContainer, ...blobPath] = url.pathname.split("/");
    const container = decodeURIComponent(encodedContainer ?? "");
    if (url.protocol === "https:" && host && isBlobContainerName(container) && blobPath.some(Boolean))
      return { account: host[1], container };
  } catch {
    // Not a recognizable Blob URL; caller reports an unverified result.
  }
  return undefined;
}

function inspectBatchJson(raw, mode, { storageAccount, storageContainer } = {}) {
  const findings = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("INVALID_BATCH_JSON");
  }
  if (mode === "batch-synthesis-job") {
    const status = typeof raw.status === "string" && SAFE_CODE.test(raw.status) ? raw.status : "unknown";
    const props = raw.properties && typeof raw.properties === "object" ? raw.properties : {};
    const succeeded = Number.isInteger(props.succeededAudioCount) ? props.succeededAudioCount : undefined;
    const failed = Number.isInteger(props.failedAudioCount) ? props.failedAudioCount : undefined;
    const errorCode = typeof raw.error?.code === "string" && SAFE_CODE.test(raw.error.code) ? raw.error.code : undefined;

    if (status === "Succeeded" && typeof failed === "number" && failed > 0) {
      findings.push({
        code: "PARTIAL_SYNTHESIS_FAILURES",
        severity: "warning",
        detail: `Batch synthesis job status is Succeeded, but failedAudioCount is ${failed}.`,
      });
    }
    if (status === "Failed") {
      findings.push({
        code: "BATCH_SYNTHESIS_FAILED",
        severity: "error",
        detail: `Batch synthesis job ended in Failed state${errorCode ? ` (code: ${errorCode})` : ""}.`,
      });
    }
    return {
      mode,
      status: findings.some((f) => f.severity === "error")
        ? "failed_preflight"
        : status === "unknown"
          ? "unknown"
          : findings.some((f) => f.severity === "warning") ? "passed_with_warnings" : "passed_local_checks",
      batchSynthesis: {
        jobStatus: status,
        inputKind: ["SSML", "PlainText"].includes(raw.inputKind) ? raw.inputKind : "unknown",
        ...(succeeded !== undefined ? { succeededAudioCount: succeeded } : {}),
        ...(failed !== undefined ? { failedAudioCount: failed } : {}),
        hasResultArchive: Boolean(raw.outputs?.result),
        ...(errorCode ? { errorCode } : {}),
      },
      findings,
    };
  }

  // Transcription report file (the contentUrl of the "TranscriptionReport" entry): the only place
  // where per-input outcomes appear. Only the documented count fields and details[].status are read;
  // details[].source (may carry SAS) and any other per-entry text are never echoed.
  const isReport = Number.isInteger(raw.successfulTranscriptionsCount)
    || Number.isInteger(raw.failedTranscriptionsCount)
    || (Array.isArray(raw.details) && !Array.isArray(raw.values));
  if (isReport) {
    const details = Array.isArray(raw.details) ? raw.details : [];
    let failedDetails = 0;
    const errorKinds = {};
    for (const d of details) {
      if (d && typeof d === "object" && d.status === "Failed") {
        failedDetails += 1;
        const kind = typeof d.errorKind === "string" && SAFE_CODE.test(d.errorKind) ? d.errorKind : "unspecified";
        errorKinds[kind] = (errorKinds[kind] ?? 0) + 1;
      }
    }
    for (const [kind, count] of Object.entries(errorKinds)) {
      const hint = ERROR_KIND_HINTS[kind];
      if (hint) findings.push({ code: `FILE_ERROR_${kind}`, severity: "info", basis: "diagnostic", detail: `${count} file(s): ${hint}` });
    }
    const failed = Number.isInteger(raw.failedTranscriptionsCount)
      ? Math.max(raw.failedTranscriptionsCount, failedDetails)
      : failedDetails;
    const succeeded = Number.isInteger(raw.successfulTranscriptionsCount) ? raw.successfulTranscriptionsCount : undefined;
    if (failed > 0) {
      findings.push({
        code: "BATCH_FILE_FAILURES_PRESENT",
        severity: "error",
        detail: `Transcription report lists ${failed} failed input(s); review the details[] entries with status Failed locally (sources are not echoed here).`,
      });
    } else if (succeeded === 0) {
      findings.push({
        code: "NO_SUCCESSFUL_TRANSCRIPTIONS",
        severity: "warning",
        detail: "Transcription report lists 0 successful and 0 failed inputs; confirm contentUrls/contentContainerUrl matched any audio.",
      });
    }
    return {
      mode,
      status: findings.some((f) => f.severity === "error")
        ? "failed_preflight"
        : findings.some((f) => f.severity === "warning") ? "passed_with_warnings" : "passed_local_checks",
      batchTranscriptionReport: {
        ...(succeeded !== undefined ? { successfulTranscriptionsCount: succeeded } : {}),
        failedTranscriptionsCount: failed,
        detailEntries: details.length,
        ...(Object.keys(errorKinds).length ? { failedErrorKinds: errorKinds } : {}),
      },
      findings,
    };
  }

  const values = Array.isArray(raw.values) ? raw.values : undefined;
  if (!values) {
    findings.push({
      code: "UNRECOGNIZED_BATCH_FILES_JSON",
      severity: "warning",
      detail: "Expected a Transcriptions - List Files payload (top-level values[]) or a transcription report file (successfulTranscriptionsCount / failedTranscriptionsCount / details).",
    });
    return { mode, status: "unknown", findings };
  }

  // Transcriptions - List Files: one "Transcription" entry per successfully transcribed input plus one
  // "TranscriptionReport" per job. Entries carry no per-file status, so failures cannot be judged here.
  const hasNextLink = typeof raw["@nextLink"] === "string" && raw["@nextLink"].length > 0;
  const kindCounts = {};
  for (const item of values) {
    if (!item || typeof item !== "object") continue;
    const kind = typeof item.kind === "string" && SAFE_CODE.test(item.kind) ? item.kind : "unknown";
    kindCounts[kind] = (kindCounts[kind] ?? 0) + 1;
  }
  const reportListed = (kindCounts.TranscriptionReport ?? 0) > 0;
  let resultDestination;
  if (storageAccount && storageContainer) {
    const counts = { matched: 0, mismatched: 0, unparsed: 0 };
    for (const item of values) {
      if (item?.kind !== "Transcription") continue;
      const location = blobLocation(item.links?.contentUrl);
      if (!location) counts.unparsed += 1;
      else if (location.account === storageAccount && location.container === storageContainer) counts.matched += 1;
      else counts.mismatched += 1;
    }
    const incomplete = hasNextLink || counts.unparsed > 0 || counts.matched + counts.mismatched === 0;
    resultDestination = { status: incomplete ? "unknown" : counts.mismatched ? "mismatch" : "verified", ...counts };
    if (counts.mismatched) {
      findings.push({
        code: "RESULTS_NOT_IN_YOUR_STORAGE",
        severity: "warning",
        basis: "tool",
        detail: `${counts.mismatched} transcription URL(s) point to a different Blob account or container. Check the expected names and properties.destinationContainerUrl in the submit body.`,
      });
    }
    if (incomplete) findings.push({ code: "RESULT_DESTINATION_UNVERIFIED", severity: "warning", basis: "tool", detail: "Verification requires a complete list with at least one transcription result and recognizable Blob URLs for all results. Follow pagination and check blobs directly if the endpoint is not a standard Blob hostname." });
  } else {
    findings.push({ code: "STORAGE_ACCOUNT_NOT_COMPARED", severity: "info", basis: "tool", detail: "Pass both --storage-account and --storage-container to compare result URLs with the expected destination." });
  }

  if (hasNextLink) {
    findings.push({
      code: "PAGINATED_FILES_INCOMPLETE",
      severity: "warning",
      detail: "@nextLink is present; this JSON captures only one page of result files (the report entry may be on another page).",
    });
  }
  if (!reportListed && !hasNextLink) {
    findings.push({
      code: "TRANSCRIPTION_REPORT_NOT_LISTED",
      severity: "warning",
      detail: "No TranscriptionReport entry in a complete file list; confirm the transcription status is Succeeded before reading results.",
    });
  }
  findings.push({
    code: "FAILURES_ONLY_IN_TRANSCRIPTION_REPORT",
    severity: "info",
    detail: "List Files has one Transcription entry per successful input and no per-file status. Download the TranscriptionReport contentUrl locally and re-run this mode on that file to count failed inputs.",
  });

  return {
    mode,
    status: "unknown",
    batchTranscriptionFiles: {
      retainedEntries: values.length,
      paginationComplete: !hasNextLink,
      kindCounts,
      transcriptionResultFiles: kindCounts.Transcription ?? 0,
      transcriptionReportListed: reportListed,
      ...(resultDestination ? { resultDestination } : {}),
    },
    findings,
  };
}

export async function inspectSpeechAudio({ file, mode = "realtime-sdk", storageAccount, storageContainer, now } = {}) {
  if (!file) throw new Error("MISSING_INPUT");
  const normalizedMode = String(mode).toLowerCase();
  if (!MODES.has(normalizedMode)) throw new Error("INVALID_MODE");

  let handle;
  try {
    handle = await open(file, "r");
  } catch (err) {
    if (err?.code === "EISDIR") throw new Error("NOT_A_FILE");
    throw err;
  }

  let info;
  let parsedAudio;
  try {
    info = await handle.stat();
    if (!info.isFile()) throw new Error("NOT_A_FILE");

    if (JSON_MODES.has(normalizedMode)) {
      if (info.size > MAX_JSON_BYTES) throw new Error("INPUT_TOO_LARGE");
      const parsed = JSON.parse(decodeJsonText(await handle.readFile()));
      if (normalizedMode === "batch-transcription-request") return inspectBatchRequest(parsed, now ?? Date.now());
      if (normalizedMode === "batch-transcription-lookup") return inspectBatchLookup(parsed);
      return inspectBatchJson(parsed, normalizedMode, { storageAccount, storageContainer });
    }

    parsedAudio = await detectAudioContainer(handle, info.size);
  } finally {
    await handle.close();
  }

  const { _rawDurationSeconds: rawDurationSeconds, ...audio } = parsedAudio;
  const extension = extname(file).toLowerCase();
  const findings = [];

  if (audio.container === "empty") {
    findings.push({ code: "EMPTY_AUDIO_FILE", severity: "error", detail: "Audio file is 0 bytes." });
  } else if (audio.container === "unrecognized") {
    findings.push({
      code: "UNRECOGNIZED_AUDIO_CONTAINER",
      severity: "warning",
      detail: "Header bytes did not match WAV, MP3, FLAC, OGG, WebM, MP4/M4A, or AMR.",
    });
  }

  if (extension === ".wav" && audio.container !== "wav" && audio.container !== "empty" && audio.container !== "unrecognized") {
    // Only the SDK's WAV file input depends on a RIFF/WAVE header; Fast and Batch REST accept
    // compressed formats such as MP3, OGG/OPUS, FLAC and WebM.
    const sdk = normalizedMode === "realtime-sdk";
    findings.push({
      code: "WAV_EXTENSION_CONTAINER_MISMATCH",
      severity: sdk ? "error" : "info",
      detail: sdk
        ? `File has a '.wav' extension, but header bytes indicate '${audio.container}'; Speech SDK WAV file input needs a RIFF/WAVE header.`
        : `File has a '.wav' extension, but header bytes indicate '${audio.container}'; check that this format is in the REST supported-format list.`,
    });
  }

  if (audio.container === "wav") {
    if (!audio.wavFormat) {
      if (!audio.chunkScanIncomplete) {
        findings.push({ code: "MISSING_WAV_FMT_CHUNK", severity: "error", detail: "WAV file has no readable fmt chunk." });
      }
    } else {
      if (normalizedMode === "realtime-sdk" && audio.wavFormat.codec !== "pcm") {
        findings.push({
          code: "NON_PCM_WAV_FOR_REALTIME_SDK",
          severity: "warning",
          detail: `WAV codec is '${audio.wavFormat.codec}'; Speech SDK FromWavFileInput expects uncompressed PCM unless GStreamer/compressed input stream is configured.`,
        });
      }
      if (normalizedMode === "realtime-sdk" && (audio.wavFormat.sampleRate !== 16000 || audio.wavFormat.bitsPerSample !== 16)) {
        findings.push({
          code: "NON_DEFAULT_SDK_PCM_FORMAT",
          severity: "info",
          detail: `Observed ${audio.wavFormat.sampleRate} Hz / ${audio.wavFormat.bitsPerSample}-bit / ${audio.wavFormat.channels}-ch; pass explicit AudioStreamFormat if feeding PushAudioInputStream.`,
        });
      }
    }
    if (audio.chunkScanIncomplete) {
      findings.push({
        code: "WAV_CHUNK_SCAN_INCOMPLETE",
        severity: "warning",
        detail: `WAV chunk scan stopped after ${MAX_WAV_CHUNKS} chunks before reaching a 'data' chunk; audio data presence and duration remain unknown.`,
      });
    } else if (!audio.dataChunk) {
      findings.push({ code: "MISSING_WAV_DATA_CHUNK", severity: "error", detail: "WAV file has no data chunk (header-only or malformed chunk list)." });
    } else if (audio.dataChunk.declaredBytes === 0 || audio.dataChunk.availableBytes === 0) {
      findings.push({ code: "EMPTY_WAV_DATA_CHUNK", severity: "error", detail: "WAV data chunk contains no audio samples." });
    }
    if (audio.dataChunk?.truncated) {
      findings.push({
        code: "TRUNCATED_WAV_DATA_CHUNK",
        severity: "warning",
        detail: `WAV data chunk declares ${audio.dataChunk.declaredBytes} bytes, only ${audio.dataChunk.availableBytes} bytes exist.`,
      });
    }
    if (audio.dataChunk?.firstWindowAllZero) {
      findings.push({
        code: "LEADING_DIGITAL_SILENCE",
        severity: "warning",
        detail: "Initial PCM window contains only digital-silence samples; verify microphone/capture routing if NoMatch occurs.",
      });
    }
  } else if (normalizedMode === "realtime-sdk" && audio.container !== "empty" && audio.container !== "unrecognized") {
    findings.push({
      code: "COMPRESSED_AUDIO_REQUIRES_GSTREAMER_OR_REST",
      severity: "warning",
      detail: `Container '${audio.container}' is compressed; Speech SDK requires PushAudioInputStream with AudioStreamContainerFormat + GStreamer, or use Fast/Batch Transcription REST API.`,
    });
  }

  if (normalizedMode === "fast-transcription") {
    if (info.size >= FAST_MAX_BYTES) {
      findings.push({
        code: "EXCEEDS_FAST_TRANSCRIPTION_SIZE_LIMIT",
        severity: "error",
        detail: `File size (${info.size} bytes) meets or exceeds the < 500 MB Fast Transcription limit.`,
      });
    }
    if (rawDurationSeconds === undefined) {
      findings.push({
        code: "DURATION_NOT_DETERMINED",
        severity: "info",
        detail: "Duration could not be computed locally for this container; the < 5 hour Fast Transcription limit was not checked.",
      });
    } else if (rawDurationSeconds >= FAST_MAX_SECONDS) {
      const shownDuration = audio.dataChunk?.estimatedDurationSeconds ?? Number(rawDurationSeconds.toFixed(3));
      findings.push({
        code: "EXCEEDS_FAST_TRANSCRIPTION_DURATION_LIMIT",
        severity: "error",
        detail: `Estimated duration (${shownDuration}s) meets or exceeds the < 5 hour Fast Transcription limit.`,
      });
    }
  } else if (normalizedMode === "batch-transcription" && info.size > BATCH_MAX_BYTES) {
    findings.push({
      code: "EXCEEDS_BATCH_TRANSCRIPTION_SIZE_LIMIT",
      severity: "error",
      detail: `File size (${info.size} bytes) exceeds the 1 GB Batch Transcription per-file limit.`,
    });
  }

  const hasError = findings.some((f) => f.severity === "error");
  const status = hasError
    ? "failed_preflight"
    : audio.container === "unrecognized" || audio.chunkScanIncomplete
      ? "unknown"
      : findings.some((f) => f.severity === "warning") ? "passed_with_warnings" : "passed_local_checks";

  return {
    mode: normalizedMode,
    status,
    audio: {
      extension: /^\.[a-z0-9]{1,10}$/.test(extension) ? extension : extension ? "(other)" : "(none)",
      byteLength: info.size,
      ...audio,
    },
    findings,
  };
}

// Accept PowerShell-style flags without changing option values.
const KNOWN_FLAGS = new Set(["--help", "--file", "--mode", "--storage-account", "--storage-container"]);
const normalizeFlag = (a) => (/^-[A-Za-z][A-Za-z-]+$/.test(a) ? `--${a.slice(1).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()}` : a);
const isKnownFlag = (a) => a === "-h" || KNOWN_FLAGS.has(normalizeFlag(a));
function parseCli(argv) {
  const opts = { mode: "realtime-sdk" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = normalizeFlag(argv[i]);
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--file") {
      if (!argv[i + 1] || isKnownFlag(argv[i + 1])) throw new Error("USAGE");
      opts.file = resolve(argv[++i]);
    } else if (arg === "--mode") {
      if (!argv[i + 1] || isKnownFlag(argv[i + 1])) throw new Error("USAGE");
      opts.mode = argv[++i];
    } else if (arg === "--storage-account") {
      if (!argv[i + 1] || !/^[a-z0-9]{3,24}$/.test(argv[i + 1])) throw new Error("USAGE");
      opts.storageAccount = argv[++i];
    } else if (arg === "--storage-container") {
      if (!isBlobContainerName(argv[i + 1])) throw new Error("USAGE");
      opts.storageContainer = argv[++i];
    } else {
      throw new Error("USAGE");
    }
  }
  if (!opts.file || !MODES.has(String(opts.mode).toLowerCase())) throw new Error("USAGE");
  if ((opts.storageAccount || opts.storageContainer) &&
      (!opts.storageAccount || !opts.storageContainer || opts.mode.toLowerCase() !== "batch-transcription-files")) throw new Error("USAGE");
  return opts;
}

async function main() {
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
    const report = await inspectSpeechAudio(opts);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (err) {
    const code = err instanceof SyntaxError ? "INVALID_JSON" : (err?.code || err?.message || "READ_ERROR");
    process.stderr.write(`${JSON.stringify({ error: String(code) })}\n`);
    process.exit(1);
  }
}

try {
  if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
    await main();
  }
} catch {
  // Imported as module
}
