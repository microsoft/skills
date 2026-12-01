#!/usr/bin/env node
// Offline request-shape checker for Azure Speech and Azure Translator calls. Takes a sanitized URL, the header
// NAMES that were sent, how the bearer token was obtained and, optionally, `az cognitiveservices account show -o json`.
// Never contacts Azure. Header values and credential query parameters are discarded and never printed; the report
// shows host types, not host names.
// Exit codes: 0 = report written to stdout or --help, 1 = file/read/JSON error, 2 = usage/argument error.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readJsonFile } from "./json-file.mjs";

const MAX_JSON_BYTES = 16 * 1024 * 1024;
const CREDENTIAL_QUERY = /^(?:subscription-key|ocp-apim-subscription-key|api[-_]?key|sig|code|token|access[-_]?token|authorization)$/i;
const REPORT_HEADERS = new Set([
  "accept", "accept-language", "authorization", "content-length", "content-type", "expect",
  "ocp-apim-resourceid", "ocp-apim-subscription-key", "ocp-apim-subscription-region",
  "pronunciation-assessment", "transfer-encoding", "user-agent", "x-clienttraceid", "x-microsoft-outputformat",
]);
const REPORT_VERSIONS = new Set([
  "3.0", "2025-10-01-preview", "2026-06-06", "2024-04-01", "2024-05-15-preview",
  "2024-11-15", "2025-10-15", "v3.0", "v3.1", "v3.2", "v3.2-preview.1", "v3.2-preview.2",
]);
const REPORT_ACCOUNT_KINDS = new Set(["SpeechServices", "TextTranslation", "AIServices", "CognitiveServices"]);
const BEARER_KINDS = ["entra", "aad", "sts"];
const SDK_INITS = ["from-subscription", "from-endpoint", "from-authorization-token"];

function usage() {
  return [
    "Usage: node check-request-shape.mjs --service speech|translator --url <sanitized-url>",
    "         [--header <name> ...] [--bearer entra|aad|sts] [--region <region-header-value>]",
    "         [--sdk from-subscription|from-endpoint|from-authorization-token] [--account <account.json>] [--error-code <code>]",
    "",
    "Checks an Azure Speech or Azure Translator request offline: host type, path, api-version, auth headers and",
    "the resource's custom domain, network and local-auth settings. Remove secrets before invoking this tool:",
    "shell history and tool traces may record arguments. Pass header NAMES only. For a Translator key sent in",
    "the query, keep the Subscription-Key parameter name but remove its value.",
    "--bearer says how an Authorization token was obtained: entra (raw Microsoft Entra token), aad",
    "(aad#<resourceId>#<token> form) or sts (issueToken). Never contacts Azure.",
    "Exit codes: 0 = report written or --help, 1 = file/read/JSON error, 2 = usage/argument error.",
  ].join("\n");
}

const prop = (account, name) => account?.properties?.[name] ?? account?.[name];
const norm = (s) => String(s ?? "").trim().toLowerCase();

export function summarizeAccount(account) {
  if (!account || typeof account !== "object") return undefined;
  const acls = prop(account, "networkAcls") || {};
  const pna = prop(account, "publicNetworkAccess");
  const local = prop(account, "disableLocalAuth");
  return {
    kind: typeof account.kind === "string" ? account.kind : "unknown",
    location: typeof account.location === "string" ? norm(account.location).replace(/\s+/g, "") : "unknown",
    customSubdomain: typeof prop(account, "customSubDomainName") === "string" && prop(account, "customSubDomainName") ? "present" : "missing",
    publicNetworkAccess: typeof pna === "string" ? pna : "unset",
    networkDefaultAction: typeof acls.defaultAction === "string" ? acls.defaultAction : "unset",
    disableLocalAuth: local === true ? "true" : local === false ? "false" : "unset",
  };
}

const restricted = (a) => !!a && (norm(a.publicNetworkAccess) === "disabled" || norm(a.networkDefaultAction) === "deny");

export function classifyHost(service, hostname) {
  const h = norm(hostname);
  if (/^[a-z0-9][a-z0-9-]{0,62}\.cognitiveservices\.azure\.com$/.test(h)) return { type: "custom-domain" };
  if (/^[a-z0-9][a-z0-9-]{0,62}\.services\.ai\.azure\.com$/.test(h)) return { type: "foundry-services-host" };
  if (service === "translator") {
    if (h === "api.cognitive.microsofttranslator.com") return { type: "global" };
    if (/^api-(nam|eur|apc)\.cognitive\.microsofttranslator\.com$/.test(h)) return { type: "geography" };
    if (h === "api.microsofttranslator.com") return { type: "legacy-v2" };
  }
  let m = h.match(/^([a-z0-9]+)\.(stt|tts|voice|s2s|convai|commands)\.speech\.microsoft\.com$/);
  if (m) return { type: "regional-speech", region: m[1], offering: m[2] };
  m = h.match(/^([a-z0-9]+)\.api\.cognitive\.microsoft\.com$/);
  if (m) return { type: "regional-api", region: m[1] };
  return { type: "unknown" };
}

export function classifySpeechPath(pathname) {
  const p = pathname.replace(/\/+$/, "") || "/";
  let m;
  if ((m = p.match(/^(\/stt)?\/speech\/recognition\/(conversation|interactive|dictation)\/cognitiveservices\/v1$/i))) return { operation: "stt-short-audio", servicePrefix: !!m[1] };
  if ((m = p.match(/^(\/stt)?\/speech\/(recognition|universal)\//i))) return { operation: "stt-websocket", servicePrefix: !!m[1] };
  if ((m = p.match(/^(\/tts)?\/cognitiveservices\/v1$/i))) return { operation: "tts-synthesis", servicePrefix: !!m[1] };
  if ((m = p.match(/^(\/tts)?\/cognitiveservices\/voices\/list$/i))) return { operation: "tts-voices-list", servicePrefix: !!m[1] };
  if (/^\/sts\/v1\.0\/issue-?token$/i.test(p)) return { operation: "sts-token" };
  if ((m = p.match(/^(\/(?:stt|tts))?\/speechtotext(\/.*)?$/i))) {
    const rest = m[2] || "";
    const version = (rest.match(/^\/(v\d+(?:\.\d+)?(?:-preview\.\d+)?)(?:\/|$)/i) || [])[1];
    return { operation: "speech-to-text-rest", servicePrefix: !!m[1], versionSegment: version, singularTranscription: /^\/(?:v[^/]+\/)?transcription\//i.test(rest), rest };
  }
  if ((m = p.match(/^(\/(?:stt|tts))?\/texttospeech(\/.*)?$/i))) return { operation: "text-to-speech-rest", servicePrefix: !!m[1] };
  return { operation: "unknown" };
}

export function classifyTranslatorPath(pathname, hostType) {
  const p = pathname.replace(/\/+$/, "") || "/";
  if (/^\/sts\/v1\.0\/issue-?token$/i.test(p)) return { operation: "sts-token" };
  if (hostType === "custom-domain" || hostType === "foundry-services-host") {
    if (/^\/translator\/document(\/|:|$)/i.test(p) || /^\/translator\/text\/batch\//i.test(p)) return { operation: "document-translation" };
    const m = p.match(/^\/translator\/text\/v3\.0\/(translate|transliterate|detect|breaksentence|dictionary\/lookup|dictionary\/examples|languages)$/i);
    if (m) return { operation: m[1].toLowerCase(), customPathOk: true, pathVersion: "3.0" };
    const n = p.match(/^\/translator\/text\/(translate|transliterate|languages)$/i);
    if (n) return { operation: n[1].toLowerCase(), customPathOk: true, pathVersion: "2026-06-06" };
    if (/^\/(translate|transliterate|detect|breaksentence|languages)$/i.test(p)) return { operation: p.slice(1).toLowerCase(), customPathOk: false };
    return { operation: "unknown" };
  }
  const m = p.match(/^\/(translate|transliterate|detect|breaksentence|dictionary\/lookup|dictionary\/examples|languages)$/i);
  return m ? { operation: m[1].toLowerCase() } : { operation: "unknown" };
}

function authFrom(headerNames, bearer, query) {
  const set = new Set(headerNames.map(norm));
  const hasKey = set.has("ocp-apim-subscription-key") || (query && [...query.keys()].some((key) => norm(key) === "subscription-key"));
  const hasAuth = set.has("authorization");
  if (hasKey && hasAuth) return "key+bearer";
  if (hasKey) return "key";
  if (hasAuth) return bearer ? { entra: "entra-token", aad: "aad-token", sts: "sts-token" }[bearer] : "bearer-unknown";
  return "none";
}

const add = (findings, code, severity, basis, detail, fix, verify) => findings.push({ code, severity, basis, detail, ...(fix ? { fix } : {}), ...(verify ? { verify } : {}) });

const TRANSLATOR_CODES = {
  "401001": "Authentication failure that can stem from multiple header, key, or network mistakes (missing/malformed region header, missing Ocp-Apim-ResourceId with Entra, wrong service key, or calling the global endpoint under Selected networks). Check endpoint, auth method, region and network rules against Learn and the actual response.",
  "401000": "Credentials missing or invalid (Learn).",
  "401015": "Credentials are for the Speech API, not the Text API (Learn).",
  "403001": "The free (F0) quota is exhausted (Learn); not a permission problem.",
  "400002": "The category parameter is invalid (Learn).",
  "400021": "The api-version parameter is missing or invalid (Learn). Check that the selected version supports the operation.",
  "400074": "The body is not valid JSON (Learn). If the JSON is syntactically valid, also check that the shape matches the selected API version.",
  "400036": "The target language is missing or invalid (Learn).",
  "400072": "Too many array elements (Learn): Translate accepts up to 1,000.",
  "400077": "The maximum request size is exceeded (Learn): Translate accepts 50,000 characters across all target languages.",
  "400075": "The language pair and category combination isn't valid (Learn).",
  "400079": "The custom system for this language pair doesn't exist (Learn).",
  "408001": "The custom translation system is being prepared; retry in a few minutes (Learn).",
  "415000": "The Content-Type header is missing or invalid (Learn).",
};

export function checkSpeech({ url, headers, bearer, sdk, account, errorCode }) {
  const findings = [];
  const host = classifyHost("speech", url.hostname);
  const path = classifySpeechPath(url.pathname);
  const auth = authFrom(headers, bearer);
  const custom = host.type === "custom-domain";
  const verifyStatus = (expect) => `Resend the same request after the change and expect ${expect}.`;

  if (!sdk && !["stt-websocket", "unknown"].includes(path.operation) && auth === "none")
    add(findings, "SPEECH_AUTH_MISSING", "error", "learn", "This Speech REST operation needs an authentication header.", "Send the key or a supported bearer token. For issueToken, use the key header.");
  if (path.operation === "sts-token" && auth !== "none" && !auth.includes("key"))
    add(findings, "SPEECH_ISSUE_TOKEN_KEY_REQUIRED", "error", "learn", "The issueToken operation exchanges a Speech key for a token.", "Send Ocp-Apim-Subscription-Key.");
  if (["stt-short-audio", "tts-synthesis"].includes(path.operation) && !headers.some((name) => norm(name) === "content-type"))
    add(findings, "SPEECH_CONTENT_TYPE_MISSING", "error", "learn", "Content-Type is required for short-audio recognition and text-to-speech synthesis.", "Use the documented audio media type or application/ssml+xml for synthesis.");
  if (path.operation === "tts-synthesis" && !headers.some((name) => norm(name) === "x-microsoft-outputformat"))
    add(findings, "SPEECH_OUTPUT_FORMAT_MISSING", "error", "learn", "Speech synthesis requires X-Microsoft-OutputFormat.", "Send a documented audio output format.");
  if (custom && ["stt-short-audio"].includes(path.operation) && !path.servicePrefix)
    add(findings, "SPEECH_STT_PATH_NEEDS_STT_PREFIX", "warning", "learn", "On a custom-domain host, the short-audio speech-to-text path requires the /stt/ prefix (/stt/speech/recognition/{mode}/cognitiveservices/v1); omitting /stt/ returns 404 Resource not found.", "Insert /stt before /speech/recognition.", verifyStatus("200 instead of 404"));
  if (custom && ["tts-synthesis", "tts-voices-list"].includes(path.operation) && !path.servicePrefix)
    add(findings, "SPEECH_TTS_PATH_NEEDS_TTS_PREFIX", "warning", "learn", "On a custom-domain host, text-to-speech REST paths require the /tts/ prefix (/tts/cognitiveservices/v1 or /tts/cognitiveservices/voices/list); omitting /tts/ returns 404 Resource not found.", "Use /tts/cognitiveservices/v1 or /tts/cognitiveservices/voices/list.", verifyStatus("200 instead of 404"));
  if (["speech-to-text-rest", "text-to-speech-rest"].includes(path.operation) && path.servicePrefix)
    add(findings, "SPEECH_REST_PATH_HAS_SERVICE_PREFIX", "warning", "learn", "Batch, fast transcription, custom speech and batch synthesis paths only change the host on a custom domain (Learn); adding a /stt or /tts prefix returns 404 Resource not found.", "Remove the /stt or /tts prefix before /speechtotext or /texttospeech.", verifyStatus("200 instead of 404"));
  if (!custom && path.servicePrefix && ["stt-short-audio", "tts-synthesis", "tts-voices-list"].includes(path.operation))
    add(findings, "SPEECH_SERVICE_PREFIX_ON_REGIONAL_HOST", "warning", "learn", "The /stt and /tts prefixes belong to custom-domain hosts; regional hosts use {region}.stt.speech.microsoft.com or {region}.tts.speech.microsoft.com without them.", "Use the regional path without the prefix, or call the custom-domain host.");
  if (path.operation === "stt-short-audio" && !url.searchParams.get("language")?.trim())
    add(findings, "SPEECH_STT_LANGUAGE_MISSING", "error", "learn", "Short-audio speech to text requires the language query parameter; requests without it fail with HTTP 400 / 4xx (Learn).", "Append ?language=<locale>, for example language=en-US.", verifyStatus("200 instead of 400"));
  if (path.operation === "speech-to-text-rest") {
    const v = path.versionSegment ? path.versionSegment.toLowerCase() : undefined;
    if (v && ["v3.0", "v3.2-preview.1", "v3.2-preview.2"].includes(v))
      add(findings, "SPEECH_REST_VERSION_RETIRED", "warning", "learn", `Speech to text REST ${v} reached retirement on 2026-03-31 (Learn). Migrate to api-version=2025-10-15; if other calls still succeed, reproduce unrelated failures on 2025-10-15 before attributing them to version retirement.`, "Migrate to api-version=2025-10-15 (path /speechtotext/...?api-version=2025-10-15).", "Repeat the call on api-version=2025-10-15 and compare.");
    else if (v)
      add(findings, "SPEECH_REST_VERSIONED_PATH", "info", "learn", "This path uses a version segment. The current GA version is 2025-10-15 with the api-version query parameter.");
    if (!v && !url.searchParams.has("api-version"))
      add(findings, "SPEECH_REST_API_VERSION_MISSING", "warning", "learn", "The /speechtotext path has neither a /v3.x segment nor an api-version query parameter, which typically fails with 404 Resource not found.", "Add ?api-version=2025-10-15.", verifyStatus("200 instead of 404"));
    if (path.singularTranscription)
      add(findings, "SPEECH_TRANSCRIPTION_ROUTE_SINGULAR", "warning", "learn", "Batch transcription lookups use /speechtotext/transcriptions/{id} (plural); a singular /transcription/{id} path returns 404 Resource not found.", "Use /transcriptions/{id}.", verifyStatus("200 for an existing job"));
  }

  const a = account;
  if (a && (auth === "entra-token" || auth === "aad-token") && a.customSubdomain === "missing")
    add(findings, "SPEECH_ENTRA_NEEDS_CUSTOM_SUBDOMAIN", "error", "learn", "Microsoft Entra authentication needs a custom subdomain on the Speech resource (Learn).", "Create a custom domain (irreversible) and call that host, or use a key.");
  if (auth === "entra-token" && host.type.startsWith("regional"))
    add(findings, "SPEECH_RAW_ENTRA_TOKEN_ON_REGIONAL_HOST", "warning", "learn", "On a regional Speech host, Learn requires the aad#<resourceId>#<token> bearer token form for Microsoft Entra authentication (a raw token returns 401).", "Send Authorization: Bearer aad#<resourceId>#<token>, or call the custom-domain host with the raw token.", verifyStatus("200 instead of 401"));
  if (auth === "entra-token" && custom)
    add(findings, "SPEECH_RAW_ENTRA_TOKEN_ON_CUSTOM_HOST", "info", "learn", "A raw Microsoft Entra token on the custom-domain host is supported for Speech REST operations; ensure the identity has a Speech data role.");
  if (a && /key/.test(auth) && a.disableLocalAuth === "true")
    add(findings, "LOCAL_AUTH_DISABLED_KEY_SENT", "error", "learn", "disableLocalAuth is true, so keys are rejected after propagation. Learn verifies this with a 401; propagation can take minutes to several hours.", "Use Microsoft Entra ID with a Speech data role.", "Repeat with an Entra token and check the operation's documented success status.");
  if (a && restricted(a) && (auth === "sts-token" || path.operation === "sts-token"))
    add(findings, "SPEECH_STS_TOKEN_WITH_RESTRICTED_NETWORK", "warning", "learn", "Learn says issueToken-based authorization tokens work only when networking is set to All networks, otherwise token requests get Forbidden or BadRequest. Results can differ by caller and network path.", "Send Ocp-Apim-Subscription-Key, or use Microsoft Entra ID.", "Repeat with the key header and expect 200.");
  if (a && a.publicNetworkAccess === "Disabled" && host.type.startsWith("regional"))
    add(findings, "SPEECH_REGIONAL_HOST_WITH_PUBLIC_ACCESS_DISABLED", "warning", "learn", "Public network access is disabled, so calls must go through the private endpoint and the custom-domain host, not the regional host.", "Call https://<custom>.cognitiveservices.azure.com from inside the network.");
  if (a && restricted(a) && host.type === "regional-speech")
    add(findings, "SPEECH_REGIONAL_HOST_401_CAN_BE_NETWORK", "warning", "diagnostic", "Under Selected networks, regional Speech hosts can return an empty 401 when the client IP is outside the allowlist, so a 401 does not prove the key is wrong.", "Compare the custom-domain voices endpoint from the same client. A 403 with the firewall message confirms that the custom-domain call is blocked; a 200 only verifies that endpoint.", "Repeat the original call from an allowed network.");

  if (sdk === "from-subscription" && a && a.customSubdomain === "present") {
    const pe = a.publicNetworkAccess === "Disabled";
    add(findings, "SPEECH_SDK_FROM_SUBSCRIPTION_WITH_CUSTOM_DOMAIN", pe ? "error" : "warning", "learn", pe ? "Learn: with a private endpoint, region-based FromSubscription() initialization gets 401; use FromEndpoint() with the custom-domain endpoint." : "Learn: after enabling a custom domain (and especially with private endpoints), use FromEndpoint() with the custom-domain endpoint instead of region-based FromSubscription().", "Use SpeechConfig.FromEndpoint(new Uri(\"https://<custom>.cognitiveservices.azure.com\"), key or credential).", "Rerun recognition and expect RecognizedSpeech.");
  }
  if (sdk && a && restricted(a))
    add(findings, "SPEECH_SDK_1006_CAN_BE_NETWORK", "info", "diagnostic", "ConnectionFailure 1006 alone does not distinguish network access from token or endpoint issues. Check the original SDK route and the resource's network rules.");
  if (sdk === "from-authorization-token" && auth === "entra-token")
    add(findings, "SPEECH_SDK_RAW_ENTRA_TOKEN_WITH_REGION", "warning", "learn", "Passing a raw Entra token to FromAuthorizationToken(token, region) can cancel with ConnectionFailure 1006 without an explicit 401. Use aad#<resourceId>#<token> or initialize with FromEndpoint on the custom-domain host.", "Pass aad#<resourceId>#<token>, or use FromEndpoint with the custom-domain endpoint and a token credential. The identity also needs a Speech data role (Cognitive Services Speech User or Speech Contributor); Cognitive Services Contributor has no data actions.", "Rerun recognition and expect RecognizedSpeech instead of Canceled.");
  if (host.type === "unknown")
    add(findings, "HOST_TYPE_UNKNOWN", "info", "tool", "The host is not a Speech regional host or a custom-domain host; a proxy or gateway in between can answer with its own errors.");
  if (errorCode && /^404$/.test(String(errorCode)))
    add(findings, "SPEECH_404_ROUTE_VS_ENTITY", "info", "diagnostic", "Check the 404 body: code \"404\" with \"Resource not found\" indicates a route or api-version mismatch, whereas code \"NotFound\" (\"The specified entity cannot be found\") indicates a valid route whose ID was not found on this resource.");
  return { host, path, auth, findings };
}

export function checkTranslator({ url, headers, bearer, region, account, errorCode }) {
  const findings = [];
  const host = classifyHost("translator", url.hostname);
  const path = classifyTranslatorPath(url.pathname, host.type);
  const auth = authFrom(headers, bearer, url.searchParams);
  const set = new Set(headers.map(norm));
  const hasRegion = set.has("ocp-apim-subscription-region") || [...url.searchParams.keys()].some((key) => norm(key) === "subscription-region");
  const a = account;
  const multi = a && /^(aiservices|cognitiveservices)$/i.test(a.kind);
  const regionalResource = a && (multi || (a.location !== "global" && a.location !== "unknown"));
  const globalish = host.type === "global" || host.type === "geography";
  const verify = "Resend the same request after the change and expect 200.";

  if (host.type === "legacy-v2")
    add(findings, "TRANSLATOR_V2_HOST", "error", "learn", "api.microsofttranslator.com is the retired Translator V2 host (retired May 24, 2021 per Learn).", "Use https://api.cognitive.microsofttranslator.com/translate with api-version=3.0 or 2026-06-06.");
  if (path.operation === "document-translation")
    add(findings, "TRANSLATOR_DOCUMENT_TRANSLATION", "info", "tool", "This is Document Translation; use the Document Translation preflight in this skill.");
  const customHost = host.type === "custom-domain" || host.type === "foundry-services-host";
  const textOperation = !["sts-token", "document-translation", "unknown"].includes(path.operation);
  const requiresBody = textOperation && path.operation !== "languages";
  const apiVersion = url.searchParams.get("api-version");
  if (requiresBody && auth === "none")
    add(findings, "TRANSLATOR_AUTH_MISSING", "error", "learn", "This Translator operation requires authentication.", "Provide the names of the key or Authorization headers used by the app and check the endpoint-specific header rules.");
  if (path.operation === "sts-token" && !auth.includes("key"))
    add(findings, "TRANSLATOR_ISSUE_TOKEN_KEY_REQUIRED", "error", "learn", "The issueToken operation exchanges a Translator key for a token.", "Send Ocp-Apim-Subscription-Key.");
  if (textOperation) {
    if (!apiVersion?.trim())
      add(findings, "TRANSLATOR_API_VERSION_MISSING", "error", "learn", "Text translation requires the api-version query parameter: 3.0 or 2026-06-06 (Learn; missing or invalid returns 400021).", "Add ?api-version=3.0 or ?api-version=2026-06-06 and use the request body for that version.", verify);
    else if (apiVersion === "2025-10-01-preview")
      add(findings, "TRANSLATOR_PREVIEW_VERSION", "warning", "learn", "Learn: 2025-10-01-preview is deprecated 90 days after 2026-06-06 GA; migrate to api-version=2026-06-06.", "Set api-version=2026-06-06.", verify);
    else if (!["3.0", "2026-06-06"].includes(apiVersion))
      add(findings, "TRANSLATOR_API_VERSION_UNKNOWN", "warning", "learn", "Learn documents api-version=3.0 and api-version=2026-06-06 for text translation; this value is neither.", "Use 3.0 or 2026-06-06.", verify);
    if (apiVersion === "2026-06-06" && ["detect", "breaksentence", "dictionary/lookup", "dictionary/examples"].includes(path.operation))
      add(findings, "TRANSLATOR_METHOD_REMOVED_IN_2026", "error", "learn", `${path.operation} is no longer supported in 2026-06-06 (Learn migration guide) and can fail with 400021 (API version not valid).`, path.operation === "detect" ? "Keep api-version=3.0 for Detect, or move to Azure AI Language language detection." : "Keep api-version=3.0 for this method, or replace it as the migration guide describes.", verify);
    if (apiVersion === "3.0") {
      const requiredQuery = {
        translate: ["to"],
        transliterate: ["language", "fromScript", "toScript"],
        "dictionary/lookup": ["from", "to"],
        "dictionary/examples": ["from", "to"],
      }[path.operation] ?? [];
      const missing = requiredQuery.filter((name) => !url.searchParams.getAll(name).some((value) => value.trim()));
      if (missing.length)
        add(findings, "TRANSLATOR_REQUIRED_QUERY_MISSING", "error", "learn", `Translator 3.0 ${path.operation} requires these query parameters: ${missing.join(", ")}.`, "Set each missing parameter to a supported, nonempty value.", verify);
    }
    if (apiVersion === "2026-06-06" && path.operation === "translate" && url.searchParams.has("to"))
      add(findings, "TRANSLATOR_2026_USES_TARGETS", "warning", "learn", "2026-06-06 takes target languages from inputs[].targets[].language in the body, not the to query parameter. Sending a 3.0-style body with 2026-06-06 can return 400074 (not valid JSON).", "Send {\"inputs\":[{\"text\":\"...\",\"targets\":[{\"language\":\"de\"}]}]} and drop to=.", verify);
    if (customHost && path.pathVersion && ["3.0", "2026-06-06"].includes(apiVersion) && path.pathVersion !== apiVersion)
      add(findings, "TRANSLATOR_PATH_VERSION_MISMATCH", "warning", "learn", `On the custom-domain endpoint Learn uses /translator/text/v3.0/<operation> for 3.0 and /translator/text/<operation> for 2026-06-06. This path is the ${path.pathVersion} form but api-version=${apiVersion}, which returns 404 Resource not found.`, apiVersion === "3.0" ? "Use /translator/text/v3.0/<operation>?api-version=3.0." : "Use /translator/text/<operation>?api-version=2026-06-06.", verify);
  }
  if (customHost && path.customPathOk === false)
    add(findings, "TRANSLATOR_CUSTOM_PATH", "warning", "learn", "On the custom-domain endpoint the text path is /translator/text/v3.0/<operation> for api-version=3.0 or /translator/text/<operation> for api-version=2026-06-06.", "Add the /translator/text prefix that matches your api-version.", verify);

  if (globalish && auth === "key") {
    if (regionalResource && !hasRegion)
      add(findings, "TRANSLATOR_REGION_HEADER_MISSING", "error", "learn", "Regional and multi-service Translator resources need Ocp-Apim-Subscription-Region on the global endpoint (Learn). Missing or mismatched headers can return 401001, so the code alone does not say which header is wrong.", "Add Ocp-Apim-Subscription-Region: <resource region>, for example eastus.", verify);
    if (!a && !hasRegion)
      add(findings, "TRANSLATOR_REGION_HEADER_UNKNOWN", "warning", "learn", "No region header was sent. That only works for a Global Translator resource; regional and multi-service resources need Ocp-Apim-Subscription-Region.", "Pass --account to check, or add the region header.");
  }
  if (hasRegion && region !== undefined) {
    if (/[\sA-Z]/.test(region))
      add(findings, "TRANSLATOR_REGION_VALUE_FORMAT", "warning", "diagnostic", "The region header value looks like a display name (for example East US); use the lowercase Azure location name (for example eastus).", "Use the resource's location value from az cognitiveservices account show.", verify);
    else if (a && a.location !== "unknown" && a.location !== "global" && norm(region) !== a.location)
      add(findings, "TRANSLATOR_REGION_VALUE_MISMATCH", multi ? "error" : "warning", multi ? "learn" : "diagnostic", "The region header does not match the resource location. A multi-service key works only in its own region (Learn).", "Set the header to the resource location.", verify);
  }
  if (auth === "entra-token" || auth === "aad-token") {
    if (globalish && !set.has("ocp-apim-resourceid"))
      add(findings, "TRANSLATOR_ENTRA_RESOURCE_ID_MISSING", "error", "learn", "With a Microsoft Entra token on the global endpoint, Learn requires Ocp-Apim-ResourceId (the full Translator resource ID).", "Add Ocp-Apim-ResourceId, or call the custom-domain endpoint with only the bearer token.", verify);
    if (globalish && regionalResource && !hasRegion)
      add(findings, "TRANSLATOR_ENTRA_REGION_MISSING", "warning", "learn", "With Entra on the global endpoint a regional resource also needs Ocp-Apim-Subscription-Region (Learn).", "Add the region header.", verify);
    if (host.type === "regional-api" || host.type === "geography")
      add(findings, "TRANSLATOR_ENTRA_ON_REGIONAL_ENDPOINT", "error", "learn", "Learn: regional endpoints don't support Microsoft Entra authentication. Use the global endpoint with Ocp-Apim-ResourceId or the custom-domain endpoint.");
  }
  if (auth === "sts-token" && (host.type === "custom-domain" || host.type === "foundry-services-host"))
    add(findings, "TRANSLATOR_STS_TOKEN_ON_CUSTOM_HOST", "warning", "diagnostic", "issueToken access tokens are intended for the global Translator endpoint and can fail with 401 on custom-domain endpoints.", "Use the key header or a Microsoft Entra token on the custom-domain endpoint.", verify);
  if (a && restricted(a)) {
    if (globalish)
      add(findings, "TRANSLATOR_GLOBAL_ENDPOINT_WITH_SELECTED_NETWORKS", "error", "learn", "With Selected networks or private endpoints, Learn requires calling the custom endpoint instead of the global endpoint (calling the global endpoint can return 401001).", "Call https://<custom>.cognitiveservices.azure.com/translator/text/... from an allowed network.", verify);
    if (auth === "sts-token")
      add(findings, "TRANSLATOR_ACCESS_TOKEN_WITH_SELECTED_NETWORKS", "error", "learn", "With Selected networks or private endpoints you can't authenticate with an access token (Learn).", "Use the key header or Microsoft Entra ID on the custom endpoint.", verify);
    if (apiVersion === "2026-06-06")
      add(findings, "TRANSLATOR_2026_LLM_NO_PRIVATE_ENDPOINT", "info", "learn", "Learn (2026-06-06): LLM-based translation (targets[].deploymentName) requires a Microsoft Foundry resource and is not available when the Translator resource is configured with a private endpoint.");
  }
  if (a && /key/.test(auth) && a.disableLocalAuth === "true")
    add(findings, "LOCAL_AUTH_DISABLED_KEY_SENT", "error", "learn", "disableLocalAuth is true, so keys are rejected. Propagation can take minutes to several hours.", "Use Microsoft Entra ID with Cognitive Services User on the Translator resource.", "Repeat with an Entra token and expect 200.");
  if (requiresBody && !set.has("content-type"))
    add(findings, "TRANSLATOR_CONTENT_TYPE_MISSING", "error", "learn", "Content-Type is required for this Translator operation (415000 when missing or invalid).", "Send Content-Type: application/json; charset=UTF-8.", verify);
  if (errorCode !== undefined && Object.hasOwn(TRANSLATOR_CODES, String(errorCode)))
    add(findings, "TRANSLATOR_ERROR_CODE", "info", String(errorCode) === "401001" ? "diagnostic" : "learn", `${errorCode}: ${TRANSLATOR_CODES[String(errorCode)]}`);
  if (host.type === "unknown")
    add(findings, "HOST_TYPE_UNKNOWN", "info", "tool", "The host is not a Translator global, geography or custom-domain endpoint; a proxy or gateway in between can answer with its own errors.");
  return { host, path, auth, findings };
}

export function checkRequest({ service, url, headers = [], bearer, region, sdk, account, errorCode }) {
  const accountSummary = summarizeAccount(account);
  let discardedValues = false;
  const names = new Set();
  for (const raw of headers) {
    const s = String(raw);
    const idx = s.indexOf(":");
    if (idx >= 0) discardedValues = true;
    const name = norm(idx >= 0 ? s.slice(0, idx) : s);
    if (REPORT_HEADERS.has(name)) names.add(name);
  }
  const u = new URL(url);
  const unsanitized = u.username || u.password || u.hash
    || [...u.searchParams.entries()].some(([key, value]) => CREDENTIAL_QUERY.test(key) && value !== "");
  const args = { url: u, headers: [...names], bearer, region, sdk, account: accountSummary, errorCode };
  const result = service === "speech" ? checkSpeech(args) : checkTranslator(args);
  if (unsanitized) result.findings.push({ code: "CREDENTIAL_IN_URL", severity: "error", basis: "tool", detail: "The URL was not sanitized. Remove user info, the fragment and credential values before rerunning. Treat credentials recorded in a shell or tool trace as exposed." });
  if (discardedValues) result.findings.push({ code: "HEADER_VALUES_DISCARDED", severity: "warning", basis: "tool", detail: "Header values were discarded from this report. Remove them before rerunning; the invocation itself may have been recorded." });
  if (bearer === undefined && result.auth === "bearer-unknown") result.findings.push({ code: "BEARER_KIND_UNKNOWN", severity: "info", basis: "tool", detail: "An Authorization header was sent; pass --bearer entra|aad|sts to check how the token was obtained." });
  if (!accountSummary) result.findings.push({ code: "ACCOUNT_NOT_PROVIDED", severity: "info", basis: "tool", detail: "Pass --account with az cognitiveservices account show -o json to check custom domain, network and local-auth rules." });
  const hasError = result.findings.some((f) => f.severity === "error");
  const incomplete = result.host.type === "unknown" || ["unknown", "document-translation"].includes(result.path.operation);
  if (result.path.operation === "unknown") result.findings.push({ code: "OPERATION_NOT_CHECKED", severity: "warning", basis: "tool", detail: "No rule recognizes this operation. Verify the path against the service REST reference." });
  const status = hasError ? "failed_preflight" : incomplete ? "not_checked" : result.findings.some((f) => f.severity === "warning") ? "passed_with_warnings" : "passed_local_checks";
  const version = u.searchParams.get("api-version") ?? norm(result.path.versionSegment);
  return {
    tool: "check-request-shape",
    schemaVersion: 1,
    service,
    status,
    request: {
      scheme: u.protocol.replace(":", ""),
      hostType: result.host.type,
      operation: result.path.operation,
      apiVersion: version ? (REPORT_VERSIONS.has(version) ? version : "unknown") : "none",
      headers: [...names].sort(),
      auth: result.auth,
      ...(sdk ? { sdk } : {}),
    },
    account: accountSummary ? {
      ...accountSummary,
      kind: REPORT_ACCOUNT_KINDS.has(accountSummary.kind) ? accountSummary.kind : "unknown",
      location: ["global", "unknown"].includes(accountSummary.location) ? accountSummary.location : "regional",
      publicNetworkAccess: ["Enabled", "Disabled", "SecuredByPerimeter"].includes(accountSummary.publicNetworkAccess) ? accountSummary.publicNetworkAccess : "unset",
      networkDefaultAction: ["Allow", "Deny"].includes(accountSummary.networkDefaultAction) ? accountSummary.networkDefaultAction : "unset",
    } : null,
    findings: result.findings,
    verify: service === "translator"
      ? "Fix the findings and resend the same request; a valid translation returns 200. If 401001 remains, use the response and effective endpoint, network and authentication settings to continue checking; this tool cannot establish the cause."
      : "Fix every error finding, then resend the same request and expect the status named in its verify text (usually 200; 201 for a batch submit).",
    limits: [
      "Offline metadata check only: it cannot see the HTTP method, request body, response, effective DNS, proxies or role assignments.",
      "Findings with basis=diagnostic are troubleshooting leads; confirm against your actual response and Microsoft Learn.",
    ],
  };
}

// Accept PowerShell-style -Service / -ErrorCode in flag positions only (never mutates option values).
const KNOWN_FLAGS = new Set(["--help", "--service", "--url", "--header", "--bearer", "--region", "--sdk", "--account", "--error-code"]);
const normalizeFlag = (a) => (/^-[A-Za-z][A-Za-z-]+$/.test(a) ? `--${a.slice(1).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()}` : a);
const isKnownFlag = (a) => a === "-h" || KNOWN_FLAGS.has(normalizeFlag(a));
function parseCli(argv) {
  const opts = { headers: [] };
  const need = (i) => { if (!argv[i + 1] || isKnownFlag(argv[i + 1])) throw new Error("USAGE"); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = normalizeFlag(argv[i]);
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--service") { opts.service = norm(need(i)); i += 1; }
    else if (arg === "--url") { opts.url = need(i); i += 1; }
    else if (arg === "--header") { opts.headers.push(need(i)); i += 1; }
    else if (arg === "--bearer") { opts.bearer = norm(need(i)); i += 1; }
    else if (arg === "--region") { opts.region = need(i); i += 1; }
    else if (arg === "--sdk") { opts.sdk = norm(need(i)); i += 1; }
    else if (arg === "--account") { opts.accountFile = resolve(need(i)); i += 1; }
    else if (arg === "--error-code") { opts.errorCode = need(i); i += 1; }
    else throw new Error("USAGE");
  }
  if (!["speech", "translator"].includes(opts.service) || !opts.url) throw new Error("USAGE");
  if (opts.bearer !== undefined && !BEARER_KINDS.includes(opts.bearer)) throw new Error("USAGE");
  if (opts.sdk !== undefined && !SDK_INITS.includes(opts.sdk)) throw new Error("USAGE");
  try {
    const u = new URL(opts.url);
    if (!["https:", "wss:", "http:", "ws:"].includes(u.protocol)) throw new Error("USAGE");
  } catch {
    throw new Error("USAGE");
  }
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
    const account = opts.accountFile ? readJsonFile(opts.accountFile, MAX_JSON_BYTES) : undefined;
    const report = checkRequest({ ...opts, account });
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
    await main();
  }
} catch {
  // Imported as module
}
