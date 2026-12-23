# LangGraph Production Readiness on Foundry

Use only for the requested production changes or guidance, not as a standard re-host checklist. See the [LangGraph hosting guide](https://github.com/langchain-ai/langchain-azure/blob/main/libs/azure-ai/docs/hosting/host-langgraph-on-foundry.md) for full examples.

## Persistence and user isolation

- Keep a compatible backend that meets the app's requirements. For managed checkpoints, use `langchain-azure-ai` version `1.3.0` or later with the `hosting` extra, preserving existing extras. Explicitly compile the Foundry graph with `FoundryCheckpointSaver(user_isolation=True)` from `langchain_azure_ai.agents.hosting`. It uses Foundry State Store in the hosted runtime, without a separate storage account. It is async-only; with a custom `ResponsesHostServer`, keep the saver's async context open for the lifetime of `run_async()`.
- For an external async Cosmos DB saver or Blob-backed artifacts, grant the runtime identity the relevant data-plane access. Foundry project permissions do not grant it. Hosted files are scoped to the session; virtual files in graph state follow the checkpoint lifecycle instead.
- Keep `langgraph.json` pointing at the Studio graph without a custom checkpointer. Construct the saver in a Foundry-only module or inside a zero-argument Foundry factory, so importing the Studio graph does not instantiate it. Use a separate Foundry manifest for the checkpointed export, passing the same `--config` to `foundry_host.py` and the local `startupCommand`. Reuse the original graph construction and nodes.
- Local runs do not enforce hosted user isolation. In a test deployment, verify state with the same authenticated user and conversation in a new session, then verify a different authenticated user cannot read it.

## Unfinished-request recovery

For Responses, use a durable async checkpointer and pass `--option resilient_background=true` to both the local `startupCommand` and the deployed launcher. With `run.main([...])`, pass `"--option"` and `"resilient_background=true"` as separate arguments. Clients send `background=true` and `store=true` and retain the response ID for polling or stream replay; steering is available where supported.

Make external effects idempotent. In a test deployment, interrupt the hosted runtime while a request is in flight and let it restart. Retrieve the original response by ID and verify completion, restored state, and no duplicate effects. Disconnecting the client or passing a completed-turn smoke test does not prove crash recovery. If the user asks how to verify recovery or inspect state, explain the steps without adding test or diagnostic hooks unless they explicitly ask for those changes.

Migrating historical threads/checkpoint data, adapting LangGraph Server `/runs`, `/threads`, or `/state` clients, and replacing ignored `langgraph.json` platform settings (`store`, `auth`, custom `http` routes) are separate work.

## State inspection

Foundry Portal does not have a Studio-style graph-state viewer; its Files view does not show files stored in graph state. `azd ai agent state-stores items list/show` works only for non-user-isolated stores. For isolated state, use application diagnostics in the authorized user's context; for external stores, use the backend's authorized read tools.

## Tracing and Entra ingestion

- `enable_auto_tracing()` already registers `AzureAIOpenTelemetryTracer`. Do not add a manual tracer for operations already instrumented by the host or SDK, or register a second `TracerProvider`.
- Entra-authenticated ingestion requires `Monitoring Metrics Publisher` on Application Insights for both the project identity and the agent runtime identity (`instance_identity.principal_id` in `azd ai agent show --output json`). Read only the identity field and do not emit the full agent definition. If access is missing, have an authorized operator grant it after confirmation; diagnosing traces or configuring instrumentation does not authorize RBAC changes.
- Keep `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT=false` in production. If using `enable_auto_tracing()`, verify SDK content recording is also off: `AZURE_TRACING_GEN_AI_CONTENT_RECORDING_ENABLED` is separate and an explicit `enable_content_recording` argument takes precedence. Enable content capture only in controlled tests.

## Post-migration baseline evaluation

Reuse the pre-migration dataset, evaluators, and pass criteria against the hosted Responses endpoint. Start a fresh conversation per independent case; keep the same authenticated user and `conversation` across turns in a multi-turn case. For checks that read local callbacks or graph state, obtain equivalent evidence from hosted outputs or correlated traces and report unobservable assertions rather than counting them as passes.
