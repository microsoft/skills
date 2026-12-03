# Retired and retiring Azure AI API versions

For `410 Gone`/`ApiVersionRetired`, migration planning, or "which of our calls
use a retired version" across Document Intelligence, Content Understanding,
Speech to text, Vision, Language, LUIS, QnA Maker, Translator and Face
attributes. Lifecycle table checked **2026-11-29**; recheck the linked Learn
page before planning.

## Workflow

1. With Node.js 22+, scan the code and config the app ships from
   `<skill-directory>` using the
   [scanner](../scripts/scan-ai-api-versions.mjs)
   ([Bash](../scripts/scan-ai-api-versions.sh) / [PowerShell](../scripts/scan-ai-api-versions.ps1)
   launchers; PowerShell accepts PascalCase `-Path` / `-MaxFiles` and exits `3`
   if Node 22+ is missing). It prints relative paths, line numbers and
   lifecycle entries, never line content. It skips dependency, VCS, cache and
   build-output folders (`node_modules`, `.git`, `dist`, `build`, `out`, `obj`,
   `target`, virtual envs) and lists what it skipped in `scan.skippedDirectories`
   and `scan.skippedExtensions`; scan those paths directly if they hold source:

   ```bash
   node "<skill-directory>/scripts/scan-ai-api-versions.mjs" --path "<repo-or-folder>"
   ```

   ```powershell
   & node "<skill-directory>\scripts\scan-ai-api-versions.mjs" --path "<repo-or-folder>"
   ```

   Without Node, run the pattern search below from the target repository root
   (prints file and line number only; covers the high-risk retired and
   deprecated versions in the table below):

   ```bash
   grep -rnoE "api-version=(2024-07-31-preview|2024-02-29-preview|2023-10-31-preview|2024-12-01-preview|2025-05-01-preview|2022-07-31-preview|2022-10-12-preview|2023-02-01-preview|2023-04-01-preview|2023-07-01-preview|v4\.0-preview\.1|2022-10-01-preview|2023-11-15-preview|2025-10-01-preview)|/vision/v(1\.0|2\.0|2\.1|3\.0|3\.1)/|/speechtotext/v3\.(0|2-preview\.[12])/|/text/analytics/v2\.[01]/|/luis/|/qnamaker/|api\.microsofttranslator\.com/[Vv]2/|returnFaceAttributes=[^&\"' ]*(emotion|gender)" --exclude-dir={node_modules,.git} . | cut -d: -f1,2
   ```

   ```powershell
   Get-ChildItem -Recurse -File | Where-Object FullName -notmatch '\\(node_modules|\.git)\\' | Select-String -Pattern 'api-version=(2024-07-31-preview|2024-02-29-preview|2023-10-31-preview|2024-12-01-preview|2025-05-01-preview|2022-07-31-preview|2022-10-12-preview|2023-02-01-preview|2023-04-01-preview|2023-07-01-preview|v4\.0-preview\.1|2022-10-01-preview|2023-11-15-preview|2025-10-01-preview)|/vision/v(1\.0|2\.0|2\.1|3\.0|3\.1)/|/speechtotext/v3\.(0|2-preview\.[12])/|/text/analytics/v2\.[01]/|/luis/|/qnamaker/|api\.microsofttranslator\.com/[Vv]2/|returnFaceAttributes=[^&"'' ]*(emotion|gender)' | ForEach-Object { "$($_.Path):$($_.LineNumber)" }
   ```

2. Migrate each confirmed finding, then **verify**: check `scan.incompleteReasons`,
   `scan.skippedDirectories` and `scan.skippedExtensions`, and rescan the missed
   content if `status` is `incomplete_scan`. Confirm the
   original rule and version no longer match the migrated calls; the same file
   can still match a notice for the replacement. Repeat the migrated operation
   and confirm its documented result (for example `202` with `Operation-Location`
   and a terminal `succeeded` result for asynchronous analyze).

## Lifecycle table

Confirm exact retirement schedules on the linked Learn pages before planning a
migration.

| Product / version | Lifecycle status (Learn) | Move to |
|---|---|---|
| Document Intelligence `2024-07-31-preview`, `2024-02-29-preview`, `2023-10-31-preview` | End of support 2026-06-30 (`410 Gone`); custom models trained on them retire too | `2024-11-30` (v4.0); retrain custom models |
| Document Intelligence `v2.0`, `2022-06-30-preview`, `2023-02-28-preview` | Legacy / superseded Form Recognizer previews and `v2.0` (may return `410 Gone`) | `2024-11-30` (v4.0) |
| Document Intelligence `v2.1` / `2022-08-31` | End of support 2027-09-15 (`v2.1`) / 2029-03-30 (`2022-08-31`) | `2024-11-30` (v4.0) |
| Content Understanding `2024-12-01-preview`, `2025-05-01-preview` | Retired previews (`410 Gone`) | `2025-11-01`; recreate analyzers |
| Speech to text `v3.0`, `3.2-preview.1`, `3.2-preview.2` | Retired 2026-03-31 | `?api-version=2025-10-15` |
| Speech to text `2024-05-15-preview` | Retires on a date to be announced | `2025-10-15` |
| Vision `v1.0`, `v2.0`, `v3.0`, `v3.1` (and legacy `v2.1`) | Retired 2026-09-13 (`410 ApiVersionRetired`) | Image Analysis 4.0 or v3.2 (both retire 2028-09-25); OCR: Document Intelligence Read |
| Image Analysis 4.0 previews (`2022-07-31-preview` … `2023-07-01-preview`, `v4.0-preview.1`) | Retired 2025-03-31 (`410 Gone`) | `2024-02-01` |
| Image Analysis 4.0 GA and v3.2 (incl. containers) | Retire 2028-09-25 | Plan migration (see Learn migration options) |
| Language `:analyze-text` `2022-10-01-preview`, `2023-11-15-preview` | Legacy previews not listed among supported `:analyze-text` GA versions (`2022-10-01-preview` remains listed for CLU authoring) | `2025-11-01` (REST ref) or `2024-11-01` (`model-lifecycle` GA table; `2026-05-01` for Text PII) |
| Text Analytics `v2.0` / `v2.1` | Legacy endpoint format superseded by unified Language endpoint (may return `410 Gone`) | `/language/:analyze-text` |
| LUIS | Retired 2026-03-31 (Language page; Bot Service page lists 2025-10-01) | CLU from an existing export or retained training assets: [Language](language/clu-cqa-and-luis-migration.md) |
| QnA Maker | Retired 2025-03-31; custom question answering retires 2029-03-31 | Custom question answering or Microsoft Foundry |
| Translator V2 (`api.microsofttranslator.com/V2`) | Retired 2021-05-24 | `3.0` or `2026-06-06` |
| Translator text `2025-10-01-preview` | Deprecated 90 days after `2026-06-06` GA | `2026-06-06`; body and paths differ from `3.0`: [Translator](translator/text-translation-request-and-auth.md#two-api-versions-path-body-and-methods-must-match) |
| Face `returnFaceAttributes` `emotion`, `gender` / `age`, `smile`, `facialHair`, `hair`, `makeup` | Retired (`emotion`, `gender`) / limited (`age`, `smile`, `facialHair`, `hair`, `makeup`); returns `403 UnsupportedFeature` | Remove the attribute |

## Reading the results

- A documented retirement (such as Speech `v3.0`, retired 2026-03-31 per Learn)
  is always a reason to migrate. If other calls on a retired version still
  succeed, reproduce the failing call on the supported version before
  attributing an unrelated error (such as `404`) to retirement.
- For a `410`, confirm the response is from the intended service and that the
  body identifies an API-version retirement before choosing a replacement.
- The scanner sees literal URLs only, not versions chosen by SDK defaults,
  environment variables or code that builds URLs at runtime. A base URL
  (`.../vision/v3.1`) is matched only when its version segment is literal on
  one line. The `grep` / `Select-String` fallback matches fewer forms and
  needs a trailing `/` after the version. A clean scan is not proof that no
  retired version is in use.

## Sources

- [Document Intelligence migration](https://learn.microsoft.com/azure/ai-services/document-intelligence/versioning/migration-guide-overview) | [Content Understanding preview to GA](https://learn.microsoft.com/azure/ai-services/content-understanding/how-to/migration-preview-to-ga) | [Speech to text REST](https://learn.microsoft.com/azure/ai-services/speech-service/rest-speech-to-text)
- [Vision what's new](https://learn.microsoft.com/azure/ai-services/computer-vision/whats-new) | [Image Analysis migration](https://learn.microsoft.com/azure/ai-services/computer-vision/migration-options) | [Language model lifecycle](https://learn.microsoft.com/azure/ai-services/language-service/concepts/model-lifecycle) | [Language Analyze Text REST (2025-11-01)](https://learn.microsoft.com/rest/api/language/analyze-text/analyze-text?view=rest-language-analyze-text-2025-11-01)
- [LUIS migration](https://learn.microsoft.com/azure/ai-services/language-service/reference/migrate) | [Bot Service LUIS & QnA Maker](https://learn.microsoft.com/azure/bot-service/bot-builder-concept-luis) | [Custom question answering overview](https://learn.microsoft.com/azure/ai-services/language-service/question-answering/overview) | [Face attributes](https://learn.microsoft.com/azure/ai-services/face/concept-face-detection#attributes) | [Translator 2026-06-06 migration](https://learn.microsoft.com/azure/ai-services/translator/text-translation/how-to/migrate-to-2026-06-06) | [Translator V3 migration](https://learn.microsoft.com/azure/ai-services/translator/text-translation/how-to/migrate-to-v3)
