# Speech request shape, authentication and custom speech model expiry

For Speech REST or SDK calls that fail with `400`/`401`/`403`/`404` or SDK
`ConnectionFailure` after a custom domain, private endpoint, network rule or
Microsoft Entra ID change, and for custom speech endpoints that silently lost
accuracy. Batch job storage and lookups: [batch jobs](batch-jobs.md). SDK
logs: [diagnostics](diagnostics.md). Voice agents: `microsoft-foundry`.

## Workflow

1. Collect the route and only necessary, nonsecret query parameters (such as
   `api-version` and `language`), header **names**, bearer token type, and
   `az cognitiveservices account show -n <name> -g <rg> -o json` (no keys).
   Before passing `--url`, remove credentials, fragments and sensitive
   query values. Shell history and tool traces can record arguments.
2. With Node.js 22+, run from `<skill-directory>` using the
   [request-shape checker](../../scripts/check-request-shape.mjs)
   ([Bash](../../scripts/check-request-shape.sh) / [PowerShell](../../scripts/check-request-shape.ps1)
   launchers; PowerShell accepts PascalCase flags like `-Service`, `-Url`,
   `-Header`, `-Account` and exits `3` if Node 22+ is missing):

   ```bash
   node "<skill-directory>/scripts/check-request-shape.mjs" --service speech --url "<url>" --header Ocp-Apim-Subscription-Key --account account.json
   ```

   ```powershell
   & node "<skill-directory>\scripts\check-request-shape.mjs" --service speech --url "<url>" --header Ocp-Apim-Subscription-Key --account account.json
   ```

   Add `--bearer entra|aad|sts` when an `Authorization` header is sent and
   `--sdk from-subscription|from-endpoint|from-authorization-token` for SDK apps.
   Without Node, compare with the tables below.
3. Apply the fix, then **verify** with the step in the last column.

## Host and path

| Call | Regional host | Custom-domain host | Verify |
|---|---|---|---|
| Short-audio STT | `{region}.stt.speech.microsoft.com/speech/recognition/{mode}/cognitiveservices/v1` | `/stt/speech/recognition/...` (Learn; omitting `/stt/` returns `404 Resource not found`) | `200` |
| `language=` query | Required on both (Learn: missing gives `4xx` / `400`) | Same | `200` |
| TTS / voices list | `{region}.tts.speech.microsoft.com/cognitiveservices/v1`, `.../voices/list` | `/tts/cognitiveservices/v1`, `/tts/cognitiveservices/voices/list` (omitting `/tts/` returns `404 Resource not found`) | `200` |
| `/speechtotext`, `/texttospeech` | Same path | Only the host changes (Learn; adding `/stt` or `/tts` returns `404`) | `200` |

## Authentication

| Situation | What happens | Fix |
|---|---|---|
| Entra ID without a custom subdomain | Not supported (Learn) | Create a custom domain (irreversible: Learn) |
| Raw Entra token on a regional host | `401` | Send `Authorization: Bearer aad#<resourceId>#<token>` (Learn for short-audio STT/TTS), or call the custom-domain host with the raw token |
| SDK `FromAuthorizationToken(rawToken, region)` | Can cancel with `ConnectionFailure` `1006` without an explicit `401` | Pass `aad#<resourceId>#<token>`, or use `FromEndpoint("https://<custom>.cognitiveservices.azure.com")` with the token or a credential |
| SDK `FromSubscription(key, region)` after a custom domain | `401` when using custom domains with private endpoints (Learn) | Use `FromEndpoint` with the custom-domain endpoint |
| STS `issueToken` token, networking not **All networks** | Learn: token use works only with All networks; otherwise `Forbidden`/`BadRequest` | `Ocp-Apim-Subscription-Key`, or Entra ID |
| Key with `disableLocalAuth: true` | Keys rejected after propagation; Learn's verification uses `401`. Propagation can take minutes to several hours | Entra ID |

## Selected networks: which error means "blocked"

Common error symptoms when **Selected networks** is enabled and the client IP
is outside the allowlist:

| Call | Common symptom |
|---|---|
| Custom-domain host, key or Entra token; STS `issueToken` (regional or custom); `{region}.api.cognitive.microsoft.com/speechtotext/...` | `403` `Access denied due to Virtual Network/Firewall rules` |
| `{region}.stt.speech.microsoft.com` short audio, `{region}.tts.speech.microsoft.com` voices list | **`401` with an empty body**, which can look like a key problem |
| Speech SDK, every initialization style | `Canceled`, `ConnectionFailure` `1006`, no reason |

So before changing keys or SDK code, run
`GET https://<custom>.cognitiveservices.azure.com/tts/cognitiveservices/voices/list`
with the same key from the same machine: `403` with the firewall message means the
network rule blocks that request; `200` confirms only that the custom-domain
voices endpoint is reachable and accepts the key. It does not rule out a
network problem on the regional host or SDK path. If access was blocked, use
an allowed network or have the owner adjust the rules. **Verify** by repeating
the original call or recognition.

Roles: Entra calls need **Cognitive Services Speech User** (use and view) or
**Speech Contributor** (also create custom models and endpoints); Learn's RBAC
page also lists Cognitive Services User. **Cognitive Services Contributor has no
data actions** — confirm with
`az role definition list --name "Cognitive Services Contributor" --query "[0].permissions[0].dataActions"`
(empty). Token scope: `https://cognitiveservices.azure.com/.default`.

## Custom speech model expiry

Learn: when a custom or base model's transcription date passes, **custom
endpoint requests fall back to the latest base model** for the locale (results
still return, domain accuracy drops); **batch** requests with that model fail
(`400 ModelDeprecated`). Models expire two years after the quarter they
were created (quarters end Jan 15, Apr 15, Jul 15, Oct 15); training on a base
model is available one year after its quarter.

1. `GET {endpoint}/speechtotext/models/{id}?api-version=2025-10-15` (or
   `models/base/{id}`) and read `properties.deprecationDates.transcriptionDateTime`.
2. Check `SRModel` in final recognition result JSON (`base` indicates the base
   model produced the result). An absent `SRModel` does not prove fallback.
3. Retrain on a current base model, redeploy the endpoint (no downtime), and
   **verify** `SRModel` no longer reports `base`.

Custom speech and custom voice endpoints do not fail over between regions
(Learn): copy the model and create an endpoint in the second region.

## Sources

- [Speech private endpoints and custom domains](https://learn.microsoft.com/azure/ai-services/speech-service/speech-services-private-link) | [Short-audio STT REST](https://learn.microsoft.com/azure/ai-services/speech-service/rest-speech-to-text-short) | [TTS REST](https://learn.microsoft.com/azure/ai-services/speech-service/rest-text-to-speech)
- [Speech RBAC](https://learn.microsoft.com/azure/ai-services/speech-service/role-based-access-control) | [Entra auth](https://learn.microsoft.com/azure/ai-services/speech-service/how-to-configure-azure-ad-auth) | [Disable local auth](https://learn.microsoft.com/azure/ai-services/disable-local-auth)
- [Model lifecycle](https://learn.microsoft.com/azure/ai-services/speech-service/how-to-custom-speech-model-and-endpoint-lifecycle) | [Recognition model in results](https://learn.microsoft.com/azure/ai-services/speech-service/get-speech-recognition-results#identify-the-recognition-model) | [Resiliency](https://learn.microsoft.com/azure/ai-services/speech-service/resiliency-and-recovery-plan)
