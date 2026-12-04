---
name: azure-ai
description: "Build and troubleshoot Azure AI Search, Speech, Document Intelligence, Content Understanding, Translator, Language, Vision, Face, Content Safety, and OpenAI apps. WHEN: vector/hybrid/semantic search, indexer, Speech SDK logs, session/result ID, transcription, TTS, OCR, CU/DI 401/RBAC, translation, glossary, CLU, LUIS, Image Analysis, API retirement."
license: MIT
metadata:
  author: Microsoft
  version: "1.2.7"
---

# Azure AI Services

## Scope and Handoffs

| Request Scope | Route To |
|---------------|----------|
| Foundry projects, agents (Prompt/Hosted/Voice), model deployments (including GPT vision and language model prompting), fine-tuning, quota, project RBAC, Foundry VNet | `microsoft-foundry` |
| Foundry IQ knowledge bases and connectors | `foundry-iq` (separate `foundry-iq-skills` plugin; if absent, say so) |
| Azure API Management AI Gateway policies (`llm-content-safety`, semantic cache, token limits) | `azure-aigateway` |
| Classic AI Search, Speech SDK/REST/batch, Document Intelligence, Content Understanding, Translator, Azure Language (text analysis, CLU, question answering, LUIS migration), Azure Vision Image Analysis/Read, Face, standalone Content Safety, OpenAI SDK | Stay in `azure-ai` |
| Roles, private endpoints, Studio storage or data handling for Document Intelligence or Content Understanding calls (including CU in the Foundry portal) | Stay in `azure-ai` |

## Services and Diagnostic Workflows

Read the matching reference before diagnosing errors, validating local inputs, or collecting support evidence.

**Answer contract** for every diagnosis in this skill:
- End with a **Verify** step the user runs after the fix: the exact call or rerun and the expected result (for example `401001` → `200`, `201` on submit, `202` plus `Operation-Location` for asynchronous analyze, a clean rerun of the bundled tool, or a result URL on the user's own storage). Take it from the reference or the tool's `verify` field.
- Separate documented service contracts from local evidence and diagnostic leads; say explicitly when the available evidence cannot establish the cause or confirm a fix.

| Service | MCP / CLI | Preflight & Diagnostics |
|---------|-----------|-------------------------|
| **AI Search** (classic indexes, vector/hybrid/semantic queries, indexers/skillsets) | `azure__search` (`search_service_list`, `search_index_get`, `search_index_query`), `az search` | [Index, query, and indexer diagnostics](references/search/index-and-query-diagnostics.md) |
| **Speech** (STT, TTS, Fast/Batch Transcription, Batch Synthesis, SDK logs) | `azure__speech` (`speech_stt_recognize`, `speech_tts_synthesize`), `az cognitiveservices` | [Speech SDK client diagnostics](references/speech/diagnostics.md) \| [Audio & REST/batch preflight](references/speech/transcription-and-audio-preflight.md) \| [Request shape, auth & model expiry](references/speech/request-and-access.md) \| [Batch storage, failures & 404s](references/speech/batch-jobs.md) |
| **Document Intelligence** (`v4.0` Analyze, layout/OCR, custom extraction, classifiers, composed models) | `az cognitiveservices` | [Input, v4 migration, and Analyze diagnostics](references/document-intelligence/preflight-and-diagnostics.md) \| [Custom models, labels, and confidence](references/document-intelligence/custom-models.md) |
| **Content Understanding** (analyzers, CU Studio, model defaults, custom analyzers) | `az cognitiveservices` | [Setup, API versions, and defaults](references/content-understanding/overview-and-setup.md) \| [Custom analyzers](references/content-understanding/custom-analyzers.md) \| [Diagnostics](references/content-understanding/diagnostics.md) |
| **Access, network, and data** for Document Intelligence and Content Understanding | `azure__role` (`role_assignment_list`), `az role`, `az network` | [Roles and auth](references/foundry-tools/access-and-roles.md) \| [Studio storage](references/foundry-tools/storage-and-studio.md) \| [Private networking](references/foundry-tools/private-network.md) \| [Data handling](references/foundry-tools/data-handling.md) \| [Evidence without content](references/foundry-tools/evidence-without-content.md) |
| **Translator** (Text & Document Translation, glossaries, Blob auth, Custom Translator category) | `az cognitiveservices` | [Text translation endpoint, headers & limits](references/translator/text-translation-request-and-auth.md) \| [Document Translation & glossary preflight](references/translator/document-translation-preflight.md) |
| **Language** (text analysis: sentiment, NER, PII, key phrases, language detection; CLU, question answering, LUIS migration) | `az cognitiveservices` | [Limits, per-document errors & versions](references/language/runtime-and-limits.md) \| [CLU, CQA & LUIS migration](references/language/clu-cqa-and-luis-migration.md) |
| **Vision** (Image Analysis 4.0/3.2, Read 3.2) and **Face** (detection, Limited Access, liveness) | `az cognitiveservices` | [Image Analysis & Read](references/vision/image-analysis-and-read.md) \| [Face](references/vision/face.md) |
| **Content Safety** (standalone `text:analyze`, `image:analyze`, `text:shieldPrompt`, blocklists) | `az cognitiveservices` | [Standalone API preflight & diagnostics](references/content-safety/api-preflight-and-diagnostics.md) |
| **OpenAI** (direct SDK/API usage) | `az cognitiveservices` | [.NET SDK](references/sdk/azure-ai-openai-dotnet.md) |
| **Retired API versions** across the services above (`410 Gone`, `ApiVersionRetired`, LUIS, QnA Maker) | - | [Lifecycle table & offline scanner](references/api-version-retirement.md) |

**If Azure MCP is not enabled:** In Copilot CLI or Claude Code, ask the user to run `/mcp` and enable Azure MCP; in other hosts, ask the user to enable Azure MCP through the host's MCP configuration. Offline local preflight scripts do not require Azure MCP or Azure sign-in.

For keyless authentication patterns across Azure AI SDKs, read [Azure Authentication Best Practices](references/auth-best-practices.md).

## SDK Quick References

- **AI Search**: [Python](references/sdk/azure-search-documents-py.md) | [TypeScript](references/sdk/azure-search-documents-ts.md) | [.NET](references/sdk/azure-search-documents-dotnet.md)
- **OpenAI**: [.NET](references/sdk/azure-ai-openai-dotnet.md)
- **Vision**: [Python](references/sdk/azure-ai-vision-imageanalysis-py.md) | [Java](references/sdk/azure-ai-vision-imageanalysis-java.md)
- **Transcription**: [Python](references/sdk/azure-ai-transcription-py.md)
- **Translation**: [Python](references/sdk/azure-ai-translation-text-py.md) | [TypeScript](references/sdk/azure-ai-translation-ts.md)
- **Document Intelligence**: [.NET](references/sdk/azure-ai-document-intelligence-dotnet.md) | [TypeScript](references/sdk/azure-ai-document-intelligence-ts.md)
- **Content Safety**: [Python](references/sdk/azure-ai-contentsafety-py.md) | [TypeScript](references/sdk/azure-ai-contentsafety-ts.md) | [Java](references/sdk/azure-ai-contentsafety-java.md)

## Service Documentation

- [Azure AI Search documentation](https://learn.microsoft.com/azure/search/search-what-is-azure-search)
- [Azure AI Speech documentation](https://learn.microsoft.com/azure/ai-services/speech-service/overview)
- [Azure AI Document Intelligence documentation](https://learn.microsoft.com/azure/ai-services/document-intelligence/overview)
- [Azure Content Understanding documentation](https://learn.microsoft.com/azure/ai-services/content-understanding/overview)
- [Azure AI Translator documentation](https://learn.microsoft.com/azure/ai-services/translator/overview)
- [Azure Language documentation](https://learn.microsoft.com/azure/ai-services/language-service/overview)
- [Azure Vision Image Analysis documentation](https://learn.microsoft.com/azure/ai-services/computer-vision/overview-image-analysis) | [Face documentation](https://learn.microsoft.com/azure/ai-services/face/overview-identity)
- [Azure AI Content Safety documentation](https://learn.microsoft.com/azure/ai-services/content-safety/overview)
