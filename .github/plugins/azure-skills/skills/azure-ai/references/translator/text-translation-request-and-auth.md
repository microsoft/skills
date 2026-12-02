# Translator text translation: endpoint, headers, authentication and limits

For Translator **text** translation (`api-version=3.0` or `2026-06-06`) calls
that fail with `401`, `403`, `400`, `404`, `415` or `408`. Document Translation and glossaries:
[Document Translation preflight](document-translation-preflight.md). Translation
by prompting a chat model deployment: `microsoft-foundry`.

## Workflow

1. Collect the route, necessary nonsecret query parameters (such as `api-version`
   and `to`), header **names**, bearer token type, region header value and
   `az cognitiveservices account show -n <name> -g <rg> -o json`. Strip credentials
   and other sensitive values before any shell/tool call; traces may record
   arguments. If a key was sent in the URL, keep only `Subscription-Key=`
   without the value so the checker can recognize the auth form.
2. With Node.js 22+, run from `<skill-directory>` using the
   [request-shape checker](../../scripts/check-request-shape.mjs)
   ([Bash](../../scripts/check-request-shape.sh) / [PowerShell](../../scripts/check-request-shape.ps1)
   launchers; PowerShell accepts PascalCase flags like `-Service`, `-Url`,
   `-Header`, `-Account`, `-ErrorCode` and exits `3` if Node 22+ is missing):

   ```bash
   node "<skill-directory>/scripts/check-request-shape.mjs" --service translator --url "<url>" --header Ocp-Apim-Subscription-Key --header Content-Type --account account.json --error-code 401001
   ```

   ```powershell
   & node "<skill-directory>\scripts\check-request-shape.mjs" --service translator --url "<url>" --header Ocp-Apim-Subscription-Key --header Content-Type --account account.json --error-code 401001
   ```

   Add `--header Ocp-Apim-Subscription-Region --region <value>` when sent, and
   `--bearer entra|sts` for an `Authorization` header. Without Node, use the tables.
3. Fix, then **verify** by resending and expecting `200`.

## Two API versions: path, body and methods must match

`2026-06-06` is GA and is **not** a drop-in replacement for `3.0` (Learn). The
authentication rules below apply to both versions.

| | `api-version=3.0` | `api-version=2026-06-06` |
|---|---|---|
| Global URL | `/translate?api-version=3.0&to=de` | `/translate?api-version=2026-06-06` |
| Custom-domain path | `/translator/text/v3.0/translate` | `/translator/text/translate` |
| Body | `[{"Text":"..."}]`, targets in `to=` | `{"inputs":[{"text":"...","targets":[{"language":"de"}]}]}` |
| Methods | Translate, Transliterate, Languages, Detect, BreakSentence, Dictionary | Translate, Transliterate, Languages only |

Common errors when mixing versions:

| Mix | Typical response |
|---|---|
| Custom-domain path of one version with the other `api-version` | `404` `Resource not found` |
| Body of one version with the other `api-version` (even valid JSON) | `400074` "not valid JSON" |
| Detect or BreakSentence with `2026-06-06` | `400021` "API version not valid"; the method was removed (Learn) |
| `2026-06-06` body without `targets` | `400` "No valid translation targets were supplied" |

`2025-10-01-preview` is deprecated 90 days after `2026-06-06` GA (Learn); find
it in code with the [API version scanner](../api-version-retirement.md). Note
(Learn `2026-06-06`): LLM-based translation (`deploymentName` targeting an LLM
such as GPT-5.1) requires a Microsoft Foundry resource and is **not available**
when the Translator resource is configured with a private endpoint. **Verify**:
the same text translates with `200` on the version you moved to.

## Diagnosing `401` / `401001` authentication errors

Learn lists `401000` (credentials missing or invalid) and `401015` (a Speech
key). In practice, `401001` can appear for multiple distinct header, key, or
network mistakes, so the code alone does not identify which header is wrong.
Check the documented requirements for the endpoint and auth combination:

| Endpoint | Auth | Rule |
|---|---|---|
| Global `api.cognitive.microsofttranslator.com` | Key | Regional or multi-service resource: add `Ocp-Apim-Subscription-Region` with the resource **location** name (`eastus`, not display name `East US`). Global resources don't need it (Learn) |
| Global | Multi-service (`AIServices`) key | Region header must match that resource's region; a multi-service key works only in its own region (Learn) |
| Global | Microsoft Entra token | Also send `Ocp-Apim-ResourceId` (full resource ID) and, for a regional resource, the region header (Learn) |
| Custom `https://<name>.cognitiveservices.azure.com/translator/text/...` | Key or Entra token | Learn shows Entra without region or resource ID; custom-endpoint key examples include the region. Use the documented headers for your version and resource type |
| Global / Custom | STS `issueToken` token | Use on the global endpoint; on custom-domain endpoints, use the key header or a Microsoft Entra token |
| Any | Speech, Document Intelligence or other service's key | Rejected with an authentication error (`401015` per Learn, or generic `401001`) |

Microsoft Entra calls need **Cognitive Services User** on the Translator
resource; token scope `https://cognitiveservices.azure.com/.default`. Per
Learn's Entra ID how-to, regional endpoints do not support Entra ID and local
auth should be disabled (`disableLocalAuth: true`) when enforcing Entra ID.

## Network rules

With **Selected networks and private endpoints**, Learn requires calling the
custom endpoint (the firewall page also allows a regional endpoint) and
disallows access tokens (`issueToken`). Calling the **global endpoint** under
Selected networks can return `401001` — the same code as a header mistake —
while the custom endpoint returns `403 Access denied due to Virtual
Network/Firewall rules` for a client IP outside the allowlist. With
`disableLocalAuth: true`, keys are rejected; use Entra ID.

## Request limits (Learn, `3.0`)

| Operation | Array elements | Request size |
|---|---|---|
| Translate | 1,000 | 50,000 characters **across all target languages** (3,000 chars to 3 languages = 9,000) |
| Transliterate | 10 | 5,000 |
| Detect, BreakSentence | 100 | 50,000 |

Common error codes (Learn): `400077` request too large, `400072` too many
elements, `400050` one text too long, `400021` `api-version` missing, `400036`
bad target language, `415` / `415000` missing or invalid `Content-Type`. Hourly
character limits depend on tier; `429000`–`429002` mean throttling.
**Verify**: resend each split batch and expect `200` for every one.

## Custom Translator `category`

For `3.0`, use the deployed model's Category ID in `category`; for
`2026-06-06`, use `inputs[].targets[].deploymentName`. `400002`/`400075`/`400079`
mean the category, language pair or custom system doesn't match a deployed
model (Learn). `408001` means the system is still being prepared: retry after
a minute (Learn).

## Sources

- [Authentication and headers](https://learn.microsoft.com/azure/ai-services/translator/text-translation/reference/authentication) | [Entra ID](https://learn.microsoft.com/azure/ai-services/translator/how-to/microsoft-entra-id-auth) | [Firewalls](https://learn.microsoft.com/azure/ai-services/translator/how-to/use-firewalls)
- [Status and error codes](https://learn.microsoft.com/azure/ai-services/translator/text-translation/reference/status-response-codes) | [Service limits](https://learn.microsoft.com/azure/ai-services/translator/service-limits) | [Translate](https://learn.microsoft.com/azure/ai-services/translator/text-translation/reference/v3/translate)
- [Migrate to 2026-06-06](https://learn.microsoft.com/azure/ai-services/translator/text-translation/how-to/migrate-to-2026-06-06) | [Translate (2026-06-06)](https://learn.microsoft.com/azure/ai-services/translator/text-translation/2026-06-06/translate-api) | [V3 migration (V2 retired)](https://learn.microsoft.com/azure/ai-services/translator/text-translation/how-to/migrate-to-v3)
