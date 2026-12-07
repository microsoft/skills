# Azure Language text analysis: limits, per-document errors and versions

For synchronous `POST {endpoint}/language/:analyze-text` calls (sentiment,
key phrases, NER, PII, entity linking, language detection) that return `400`,
`413`, `410`, or a `200` where some documents have no result. CLU, custom
question answering and LUIS: [CLU, CQA and LUIS migration](clu-cqa-and-luis-migration.md).
Prompting a language model deployment: `microsoft-foundry`.

## Workflow

1. Never paste document text or IDs into chat. With Node.js 22+, run from
   `<skill-directory>` using the
   [Language validator](../../scripts/validate-language-request.mjs)
   ([Bash](../../scripts/validate-language-request.sh) / [PowerShell](../../scripts/validate-language-request.ps1)
   launchers; PowerShell uses PascalCase flags `-Request` / `-Response` and
   exits `3` if Node 22+ is missing); it prints positions and counts only:

   ```bash
   node "<skill-directory>/scripts/validate-language-request.mjs" --request body.json
   node "<skill-directory>/scripts/validate-language-request.mjs" --response response.json
   ```

   ```powershell
   & node "<skill-directory>\scripts\validate-language-request.mjs" --request body.json
   & node "<skill-directory>\scripts\validate-language-request.mjs" --response response.json
   ```

   Without Node, count `analysisInput.documents` and compare with the table, and
   read `results.errors[].error.innererror.code` from the response.
2. Fix, then **verify**: resend and expect `200` with the expected number of
   entries in `results.documents` and an empty `results.errors`. A missing
   result or a validator status of `unknown` is not success.

## A `200` can still contain failed documents

Learn: for synchronous calls, a document over the size limit is not processed
and gets an invalid-document error while the other documents are processed.
Because the HTTP status is still `200`, inspect `results.errors`:

| `innererror.code` | Cause | Fix |
|---|---|---|
| `InvalidDocument` | Document longer than 5,120 text elements, or empty text | Split long documents; drop empty ones |
| `UnsupportedLanguageCode` | The language isn't supported by this feature | Check the feature's language support, or detect language first |

## Per-request limits (Learn, synchronous)

| Feature (`kind`) | Documents per request |
|---|---|
| `LanguageDetection` | 1,000 |
| `SentimentAnalysis` (incl. opinion mining), `KeyPhraseExtraction` | 10 |
| `EntityRecognition`, `PiiEntityRecognition`, `EntityLinking` | 5 |

Each document: up to 5,120 text elements (`StringInfo.LengthInTextElements`).
Request body: up to 1 MB. The tool estimates compact UTF-8 JSON size; measure
the actual serialized request if it differs. The synchronous per-feature
document caps above are hard limits: send more documents in several requests,
or use an asynchronous job. Asynchronous jobs allow 125,000 characters across up to
25 documents, and reject the **whole** job if one document is too long (Learn).

| Whole-request rejection | Common response | Fix |
|---|---|---|
| Too many documents for the feature | `400 InvalidDocumentBatch` (Learn: HTTP 400) | Batch to the limit (e.g. 6 PII documents fail; 6 sentiment documents pass) |
| Body over 1 MB | `413 PayloadTooLarge` | Smaller batches |
| No documents | `400 MissingInputRecords` | Send at least one |
| Duplicate document `id` | `400 InvalidDocument` | Unique IDs |
| Unknown `kind` or field | `400 InvalidRequestBodyFormat` | Match the API reference |
| `modelVersion` not available | `400 ModelVersionIncorrect` | Omit it for the latest model |

Throughput (Learn, measured per feature separately): `S` / Multi-service up to
1,000 requests/second **and** 1,000 requests/minute (a 1,000-request burst uses
the full minute budget); `S0` / `F0` up to 100 requests/second and 300
requests/minute. `429` means slow down and retry with backoff.

## API versions

Legacy preview versions (`2022-10-01-preview`, `2023-11-15-preview`) on
`:analyze-text` and legacy `/text/analytics/v2.0` or `v2.1` endpoints may
return `410 Gone`. Learn's Analyze Text REST reference publishes `2025-11-01`,
while the model lifecycle page's REST table lists `2024-11-01` as latest GA
for most prebuilt features (`2026-05-01` for Text PII). Find legacy or retired
versions in code with the [API version scanner](../api-version-retirement.md).
Language Studio retires 2027-03-20 (Learn); endpoints and projects are unaffected.

## Sources

- [Data limits](https://learn.microsoft.com/azure/ai-services/language-service/concepts/data-limits) | [Model lifecycle](https://learn.microsoft.com/azure/ai-services/language-service/concepts/model-lifecycle) | [Analyze Text REST API (2025-11-01)](https://learn.microsoft.com/rest/api/language/analyze-text/analyze-text?view=rest-language-analyze-text-2025-11-01)
- [Migrate to the latest version](https://learn.microsoft.com/azure/ai-services/language-service/reference/migrate-language-service-latest) | [What's new (Language Studio retirement)](https://learn.microsoft.com/azure/ai-services/language-service/whats-new)
