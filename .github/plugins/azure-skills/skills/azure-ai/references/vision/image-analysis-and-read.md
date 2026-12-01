# Azure Vision Image Analysis and Read: inputs, polling and versions

For Image Analysis 4.0 (`/computervision/imageanalysis:analyze`), Image
Analysis 3.2 (`/vision/v3.2/analyze`) and Read 3.2 (`/vision/v3.2/read`) calls
that return `400`, `404` or `410`. Face: [Face](face.md). Structured document
extraction: Document Intelligence in this skill.

> ⚠️ Image Analysis 3.2 and 4.0, including containers, retire **2028-09-25**
> (Learn: calls fail after that date). Computer Vision
> `v1.0`/`v2.0`/`v3.0`/`v3.1` (and legacy `v2.1`) retired 2026-09-13 and return
> `410 ApiVersionRetired`. Find them with the
> [API version scanner](../api-version-retirement.md).

## Workflow

1. Check the exact image the app sends. With Node.js 22+, run from
   `<skill-directory>` using the
   [image inspector](../../scripts/inspect-image-input.mjs)
   ([Bash](../../scripts/inspect-image-input.sh) / [PowerShell](../../scripts/inspect-image-input.ps1)
   launchers; PowerShell accepts PascalCase `-File` / `-Target` and exits `3`
   if Node 22+ is missing); it reads the header only:

   ```bash
   node "<skill-directory>/scripts/inspect-image-input.mjs" --file "<image>" --target image-analysis-4.0
   ```

   ```powershell
   & node "<skill-directory>\scripts\inspect-image-input.mjs" --file "<image>" --target image-analysis-4.0
   ```

   Targets: `image-analysis-4.0`, `image-analysis-3.2`, `face-detect`. Without
   Node, check file size and the format from the file signature (for example
   PowerShell `(Get-Item <image>).Length` and the first bytes) and compare with
   the table; report dimensions as unknown.
2. Fix, then **verify**: rerun the inspector (no `error`) and resend (`200`).

## Input limits (Learn)

| Version | Formats | File size | Dimensions |
|---|---|---|---|
| Image Analysis 4.0 | JPEG, PNG, GIF, BMP, WEBP, ICO, TIFF, MPO | < 20 MB | > 50 x 50 and < 16,000 x 16,000 px |
| Image Analysis 3.2 | JPEG, PNG, GIF, BMP | < 4 MB | > 50 x 50 and < 16,000 x 16,000 px |

## Common errors

| Response | Cause | Fix |
|---|---|---|
| `400 InvalidRequest/InvalidImageSize` "dimension ... smaller than 50 and larger than 16000" | Image too small or too large | Resize |
| `400 InvalidRequest` "image size ... larger than 20971520 bytes" (4.0) / `InvalidImageSize` "too large" (3.2) | File too big for the version | Compress or resize |
| `400 InvalidRequest/InvalidImageFormat` | Not an accepted image | Convert to a listed format |
| `400 InvalidRequest` "The provided image url is not accessible" / "can not be accessed. status code: 404" | The service can't fetch the URL (private address, expired SAS, missing file) | Send the same image as binary to compare; fix the URL |
| `400 InvalidRequest/NotSupportedVisualFeature` | Unknown `features` value | Use documented features |
| `410 ApiVersionRetired` / `410 Gone` | Retired version | Image Analysis 4.0 `2024-02-01` or v3.2 |

## Read 3.2 polling

`POST /vision/v3.2/read/analyze` returns `202` and an `Operation-Location`
header. Poll that exact URL every 1–2 seconds until `succeeded` or `failed`
(Learn). `404 BadArgument` "Operation ID is invalid, expired or the results
matching this operationId have been deleted" has two common causes:

1. More than **48 hours** since the `POST`: the URL expires and the results are
   deleted (Learn). Resubmit the image.
2. Polling a **different resource** than the one that accepted the `POST`
   (for example behind a load balancer). Poll the exact `Operation-Location`
   URL on the same resource.

**Verify**: poll the same resource within 48 hours and expect `200` with
`status: succeeded`.

Learn: no further updates to v3.2; for new OCR work use Document Intelligence
Read.

## Sources

- [Image Analysis input requirements](https://learn.microsoft.com/azure/ai-services/computer-vision/overview-image-analysis#input-requirements) | [Migration options (retirement)](https://learn.microsoft.com/azure/ai-services/computer-vision/migration-options) | [What's new](https://learn.microsoft.com/azure/ai-services/computer-vision/whats-new)
- [Call the Read API](https://learn.microsoft.com/azure/ai-services/computer-vision/how-to/call-read-api) | [Read quickstart](https://learn.microsoft.com/azure/ai-services/computer-vision/quickstarts-sdk/client-library)
