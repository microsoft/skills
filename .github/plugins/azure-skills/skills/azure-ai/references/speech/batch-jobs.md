# Speech batch transcription: storage, time to live, per-file failures and 404s

For batch transcription (`api-version=2025-10-15` / `2024-11-15`) jobs whose
results are missing from your storage, whose files fail, whose submit is
rejected, or whose lookups return `404`. Audio format and limits:
[audio and REST/batch preflight](transcription-and-audio-preflight.md).
Request host/auth: [request and access](request-and-access.md).

## Workflow

Use only JSON you already have; never paste SAS URLs or keys into chat. With
Node.js 22+, run from `<skill-directory>` using the
[Speech inspector](../../scripts/inspect-speech-audio.mjs)
([Bash](../../scripts/inspect-speech-audio.sh) / [PowerShell](../../scripts/inspect-speech-audio.ps1)
launchers; PowerShell accepts PascalCase `-Mode`, `-File`, `-StorageAccount`, `-StorageContainer`
and exits `3` if Node 22+ is missing) on local files (outputs counts and labels,
never URLs or signatures):

```bash
node "<skill-directory>/scripts/inspect-speech-audio.mjs" --mode batch-transcription-request --file submit-body.json
node "<skill-directory>/scripts/inspect-speech-audio.mjs" --mode batch-transcription-files --file files.json --storage-account "<your-storage>" --storage-container "<your-container>"
node "<skill-directory>/scripts/inspect-speech-audio.mjs" --mode batch-transcription-files --file report.json
node "<skill-directory>/scripts/inspect-speech-audio.mjs" --mode batch-transcription-lookup --file lookup.json
```

```powershell
& node "<skill-directory>\scripts\inspect-speech-audio.mjs" --mode batch-transcription-request --file submit-body.json
& node "<skill-directory>\scripts\inspect-speech-audio.mjs" --mode batch-transcription-files --file files.json --storage-account "<your-storage>" --storage-container "<your-container>"
& node "<skill-directory>\scripts\inspect-speech-audio.mjs" --mode batch-transcription-files --file report.json
& node "<skill-directory>\scripts\inspect-speech-audio.mjs" --mode batch-transcription-lookup --file lookup.json
```

`lookup.json` is `{"status":404,"path":"/speechtotext/transcriptions/<id>?api-version=2025-10-15","body":{...},"facts":{"createdOnThisResource":true,"deletedByCaller":false,"reachedTerminalState":true,"timeToLiveElapsed":null}}`
(facts are `true`, `false` or `null` from your own records). For destination
verification, combine all pages of the unfiltered file list. Only
`resultDestination.status=verified` confirms that the listed transcription
URLs match the expected account and container; check the blobs themselves
in Storage to confirm they exist. Without Node, compare each
`values[].links.contentUrl` where `kind` is `Transcription`, not the report URL.

## Submit body and storage

| Check | Rule | Verify |
|---|---|---|
| `destinationContainerUrl` placement | Inside `properties`. At the root it is ignored and results go to Microsoft-managed storage (Learn) | Resubmit, list all pages of `GET .../files`, and check that each `Transcription` result URL names your account and container (not the report URL). An empty, partial or unparseable list cannot confirm the destination |
| Destination auth | Ad hoc SAS on a writable container only; no trusted services, no access-policy SAS; the storage account must allow all external traffic (Learn). A SAS without write (`w`) fails submit with `400 InvalidPayload` naming the missing `Write` permission | `201`, then results appear in the container |
| `properties.timeToLiveHours` | Required, `6`–`744` (31 days); how long the transcription is kept after it completes; `48` is a recommendation, not a default (Learn). Missing or out of range returns `400 InvalidPayload`. Results in Microsoft-managed storage are deleted with the job (Learn); verify retention for blobs in your own destination container directly | `201 Created` |
| Results without a destination | Stored by the service and deleted with the job when time to live passes or the job is deleted (Learn) | Download before then |
| Source SAS | Per file: read (`r`); `contentContainerUrl`: read + list (`rl`) (Learn). Jobs can wait up to 30 minutes to start and 24 hours to complete at peak (Learn), so short-lived SAS can expire first | Report shows the file `Succeeded` |
| No SAS (trusted services) | System-assigned identity on the Speech resource, **Storage Blob Data Reader**, a resource-instance rule for the Speech resource on the storage firewall, a plain Blob URL; Blob only, not Azure Files (Learn) | Report shows the file `Succeeded` |
| Speech outbound restriction | With `restrictOutboundNetworkAccess: true`, storage hosts missing from `allowedFqdnList` fail submit with `403` (outbound connection denied). Changes take up to 15 minutes (Learn) | `201` and a `Succeeded` job after the list update |
| Required root fields | `locale`, `displayName`, and either `contentUrls` or `contentContainerUrl` are required at root (Learn) | `201 Created` |
| `model` and `languageIdentification` | An expired model is rejected at submit (`400 ModelDeprecated`). Check `deprecationDates` or omit `model` (Learn). Combining `languageIdentification` with a custom `model` falls back to default base models (Learn) | `201` |

## Per-file failures

A job can end `Failed` (for example `InvalidUri`) or `Succeeded` with failed
files; per-file outcomes are only in the transcription report (`details[]`).
Common `errorKind` values in `details[]` (confirm against the accompanying
error message):

| `errorKind` | Likely cause | Fix |
|---|---|---|
| `DownloadRecordingsUrisAuthenticationError` | SAS expired before the file was read, lacks `r`, or storage firewall blocks access without trusted services | Longer SAS lifetime or trusted services |
| `RecordingsUriNotFound` | No blob at that URL | Fix the blob path |

## Lookup failures

| Response | Likely cause | Next step |
|---|---|---|
| `404`, body code `"404"`, `Resource not found` | No operation matched: singular `/transcription/{id}`, missing `api-version`, or an `/stt` prefix | Use `/speechtotext/transcriptions/{id}?api-version=2025-10-15` |
| `404`, `NotFound`, `The specified entity cannot be found` | Valid route, ID not on this resource | Check, in order, from your records: wrong or truncated ID; created on another resource/region/key; deleted by your code; only then time to live elapsed |
| `401`, `invalid subscription key or wrong API endpoint` | Invalid or rotated key, key used on another resource/region endpoint, or `disableLocalAuth: true` | Verify the key and creating resource's endpoint, and check `disableLocalAuth` (use Microsoft Entra ID if local auth is disabled) |
| `400`, `...use API version 2025-10-15...` | Job created with a newer api-version | Read it with that version |

All `NotFound` causes return the same body, so conclude that time to live
elapsed only after the others are ruled out (and only for a job that reached
`Succeeded` or `Failed`). **Verify**: the corrected route, or the creating
resource's endpoint and key, returns `200` for the ID.

## Sources

- [Create a batch transcription](https://learn.microsoft.com/azure/ai-services/speech-service/batch-transcription-create) | [Get results](https://learn.microsoft.com/azure/ai-services/speech-service/batch-transcription-get) | [Audio data and SAS](https://learn.microsoft.com/azure/ai-services/speech-service/batch-transcription-audio-data)
- [Transcriptions - Submit (2025-10-15)](https://learn.microsoft.com/rest/api/speechtotext/transcriptions/submit?view=rest-speechtotext-2025-10-15) | [Data loss prevention](https://learn.microsoft.com/azure/ai-services/cognitive-services-data-loss-prevention)
