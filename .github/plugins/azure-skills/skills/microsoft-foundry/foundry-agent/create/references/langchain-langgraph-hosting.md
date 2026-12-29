# LangChain and LangGraph Hosting

Use this guidance when creating, migrating, or re-hosting a Python LangChain or LangGraph agent on Foundry (Python only).

## Design Intent

Preserve the agent's existing framework behavior and minimize migration-specific code. Choose the least invasive hosting path that satisfies the requested behavior.

Treat migration as additive. Do not delete or replace user-authored code, and do not remove existing dependencies. Add only what is needed to host the existing agent.

For an existing LangGraph re-host, keep the graph, tools, model clients, and compatible state backends unless the user requests or confirms a change. Honor any hosting protocol required by the app or the user; otherwise default to Responses for this re-host.

## Checkpointer and Store Inspection

For an existing LangGraph app being re-hosted, inspect the checkpointer and store independently before editing. The following confirmation gates apply only to that scenario.

- Preserve explicit async-compatible backends, including `InMemorySaver`. A configured checkpointer does not satisfy a required `BaseStore`.
- If the app uses a sync-only or local-file backend, explain the relevant limit (async graph execution or session-scoped storage) and confirm what to do before editing. Prefer a compatible equivalent of the existing backend when it meets the requirements; do not silently replace it.
- **Missing checkpointer: pause before editing.** If `compile()` supplies no effective checkpointer, do not edit any files, including hosting configuration, until the user decides.
  1. **Explain the runtime change in the confirmation.** `langgraph dev` and LangSmith Deployment can supply a runtime checkpointer even when the graph does not pass one to `compile()`. Foundry Hosted Agent does not auto-inject one. Explain both sides of that difference: Responses message history is not a replacement for LangGraph checkpoints.
  2. **Ask which state behavior to keep.** If the app can run without checkpoints, offer Responses message history only or an explicit saver for graph state. Otherwise confirm a compatible saver for required state or interrupt/resume behavior.
- If nodes require a store (for example via `get_store()` or `runtime.store`) but no effective `store=` is supplied, explain that Foundry does not inject a default store and pause for a compatible async store decision. Do not offer to run those nodes without a store. Do not ask again about decisions the user has already made.

## Hosting Decision

| Need | Hosting path |
|------|--------------|
| Standard LangChain or LangGraph agent hosting with no custom server behavior | **Configuration-only** |
| Custom request handling, protocol behavior, lifecycle control, or other hosting behavior that configuration cannot express | **Host server integration** |

Prefer configuration-only hosting unless the user explicitly requests custom hosting behavior or the existing agent demonstrably requires it. Do not add host server integration merely because the project already contains agent code.

## Sample Selection

Honor a named sample. For configuration-only migration, name the matching protocol sample below before editing and use the configuration in this guide without looking up the sample again. For scaffolding, use the parent workflow's azd sample selection guidance. Paths are relative to [`samples/python/hosted-agents`](https://github.com/microsoft-foundry/foundry-samples/tree/main/samples/python/hosted-agents).

| Protocol or need | Sample |
|----------|--------|
| Responses (configuration-only) | [`langgraph/responses/10-run`](https://github.com/microsoft-foundry/foundry-samples/blob/main/samples/python/hosted-agents/langgraph/responses/10-run/azure.yaml) |
| Invocations (configuration-only) | [`langgraph/invocations/03-run`](https://github.com/microsoft-foundry/foundry-samples/blob/main/samples/python/hosted-agents/langgraph/invocations/03-run/azure.yaml) |
| ReAct chat with `create_agent` | `langgraph/responses/01-langgraph-chat` |
| Toolbox; Toolbox with user OAuth | `langgraph/responses/02-langgraph-toolbox`; `langgraph/responses/03-langgraph-toolbox-user-identity` |
| Multi-agent, subgraphs, deep agents | `langgraph/responses/05-workflows`, `langgraph/responses/15-branching`, `langgraph/responses/11-deep-agents` |
| Human-in-the-loop | `langgraph/responses/07-human-in-the-loop` |
| Observability | `langgraph/responses/08-observability` |
| Custom Responses server or startup/shutdown lifecycle | `langgraph/responses/12-custom-host` (`ResponsesHostServer`), only when `langgraph.json` cannot express it |

Use a host server integration sample only when the hosting decision above requires that path.

Samples provide hosting patterns only. Use their manifests, adapters, protocol wiring, and deployment configuration as references; do not treat sample application structure or conventions as the desired final application.

## Zero-code migration

For a configuration-only re-host, preserve the existing application source and tracing setup. Keep the service-level Azure Monitor env var below, and apply `enable_auto_tracing()` or other application-level tracing edits in [Model wiring and tracing](#model-wiring-and-tracing) only when explicitly requested.

In the service's `project` directory, add or reuse `langgraph.json` and bind the existing graph or factory:

```json
{"dependencies": ["."], "graphs": {"agent": "./main.py:graph"}}
```

For an existing app, ensure `pyproject.toml` or `requirements.txt` declares `langchain-azure-ai[hosting,opentelemetry]>=1.2.9` (updating an existing `langchain-azure-ai` entry in place to add missing extras or raise the floor while preserving already-compatible bounds and other extras, and keeping both extras even when leaving application tracing unchanged). Keep an existing `langchain-azure-ai` declaration unchanged only for a newly scaffolded official sample with the sample's `uv.lock`.

Add a small deployment launcher, `foundry_host.py`, next to `langgraph.json` without changing the graph code:

```python
from langchain_azure_ai.agents.hosting.run import main

if __name__ == "__main__":
    main(["--protocol", "responses"])
```

Add or merge this service in `azure.yaml` (`project: .` for root-level code):

```yaml
name: my-agent
services:
  my-agent:
    name: my-agent
    project: .
    host: azure.ai.agent
    kind: hosted
    language: python
    protocols:
      - protocol: responses
        version: 2.0.0
    startupCommand: python -m langchain_azure_ai.agents.hosting.run --protocol responses
    codeConfiguration:
      runtime: python_3_13
      entryPoint: foundry_host.py
    env:
      OTEL_AUTO_CONFIGURE_AZURE_MONITOR: "true"
```

Keep the module command in `startupCommand` for local runs. `azd` passes `codeConfiguration.entryPoint` as one argument to Python, so use the launcher path relative to the service's `project`, not module arguments. When scaffolding, pass `--entry-point foundry_host.py` even if the sample shows inline module arguments. Before running or deploying, verify the launcher exists and the graph binding resolves to the existing code.

For Invocations, use `invocations` in `protocols`, `startupCommand`, and the launcher's argument list. The entry-point filename stays the same.

Add `.env*` and `.venv/` exclusions to `.agentignore` in the service source directory, preserving existing rules. For an existing LangGraph re-host, complete the state decisions above before scaffolding, even for local-only setup.

## Model wiring and tracing

Apply these rules per model client. In a mixed app, keep the required Foundry bindings and the external clients' own credential configuration.

- **External models:** Preserve the original model and the variable names it reads. Omit `services.ai-project.deployments[]` and `AZURE_AI_MODEL_DEPLOYMENT_NAME` for external-only apps. Use the [local runtime environment](local-run.md) for local credentials; do not configure a project connection during local setup.
  - Hosted deployment requires [secret-backed runtime references](https://learn.microsoft.com/azure/foundry/agents/how-to/deploy-hosted-agent#reference-project-connections-in-environment-variables) under the original variable names. Never hardcode secrets in `azure.yaml` or use plain `${VAR}` substitution to put them in the deployment definition. Confirm before creating or wiring a project connection.
- **Foundry or Azure OpenAI models:** Keep existing Entra ID clients untouched. Confirm before replacing an existing API-key client with Entra ID. Bind or provision a Foundry model deployment only when the app uses one.

For a new or explicitly migrated Foundry model client, use the project's OpenAI-compatible base URL and a refreshable Entra token provider:

```python
import os
from azure.ai.projects import AIProjectClient
from azure.identity import DefaultAzureCredential, get_bearer_token_provider
from langchain_openai import ChatOpenAI

credential = DefaultAzureCredential()
endpoint = os.environ["FOUNDRY_PROJECT_ENDPOINT"]
with AIProjectClient(endpoint=endpoint, credential=credential) as project, project.get_openai_client() as client:
    base_url = str(client.base_url)

model = ChatOpenAI(
    model=os.environ["AZURE_AI_MODEL_DEPLOYMENT_NAME"],
    base_url=base_url,
    api_key=get_bearer_token_provider(credential, "https://ai.azure.com/.default"),
    use_responses_api=True,
    output_version="responses/v1",
)
```

When monitoring is enabled and the project includes `langchain-azure-ai[opentelemetry]`, call `enable_auto_tracing()` from `langchain_azure_ai.callbacks.tracers` inside the graph factory and set `OTEL_AUTO_CONFIGURE_AZURE_MONITOR: "true"` in the service `env` as above (for a newly scaffolded official sample whose locked dependencies omit `opentelemetry`, keep its default tracing setup unchanged).

- **OpenAI Responses correlation:** For `ChatOpenAI` with a Responses-capable endpoint, use `use_responses_api=True` and `output_version="responses/v1"` for spans with `gen_ai.response.id`. Confirm any change to existing model calling, then verify correlation in the portal after a smoke invocation.
- **Other model clients:** Do not apply these flags to clients such as `ChatAnthropic` or require an OpenAI response ID to verify their spans. Preserve their API wiring and verify available provider spans against the smoke invocation's trace in Application Insights.

## Toolbox

Use `langchain_azure_ai.tools.AzureAIProjectToolbox` and follow the [LangChain / LangGraph Toolbox integration](use-toolbox-in-hosted-agent.md#langchain--langgraph-sdk) for schema adaptation and user OAuth consent.

## Container model-inference RBAC

`ChatOpenAI` calls the project's OpenAI endpoint from the hosted container as the **agent's managed identity**, not the deploy/invoke caller.

- **Access unknown:** run one short hosted smoke test before any role lookup or grant.
- **Known gap or model-side auth denial (`401`/`403`, not throttling):** check `Foundry User` for the agent identity at project ARM scope (`Microsoft.CognitiveServices/accounts/<account>/projects/<project>`):

```bash
az role assignment list --assignee "<agent-principal-id>" --scope "<project-arm-id>" --role "Foundry User" --include-inherited --output table
```

If absent, check whether an inherited or alternative role grants model-inference access. Only if effective access is missing, have an authorized operator grant `Foundry User` at project scope before invoking or retrying:

```bash
az role assignment create --assignee-object-id "<agent-principal-id>" --assignee-principal-type ServicePrincipal --scope "<project-arm-id>" --role "Foundry User"
```

For requested persistence, user isolation, unfinished-request recovery, or post-migration support, see [LangGraph production readiness](langchain-langgraph-production.md).
