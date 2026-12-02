# Conversational language understanding, custom question answering and LUIS migration

For CLU and orchestration prediction errors, custom question answering (CQA)
projects, and apps or bots that still call LUIS or QnA Maker. Text analysis
limits: [runtime and limits](runtime-and-limits.md). Building agents or
prompting models in Foundry: `microsoft-foundry`.

## LUIS and QnA Maker are retired

| Service | Learn | What to do |
|---|---|---|
| LUIS | Runtime and authoring endpoints fully retired; "all LUIS requests fail" (Language page: 2026-03-31; the Bot Service page says 2025-10-01) | Migrate to CLU |
| QnA Maker | Retired 2025-03-31 | Custom question answering (itself retiring 2029-03-31) or Microsoft Foundry |

LUIS to CLU after retirement:

1. Use a LUIS **JSON** export saved before retirement; check source control,
   deployment artifacts or backups. The retired portal and Export API cannot
   produce a new export. If only a `.lu` file or retained training assets are
   available, map the intents, entities and utterances to the CLU schema offline
   or rebuild them in CLU.
2. Align intents, entities and utterances with the CLU project schema. Unlike
   LUIS, CLU does not let the same text carry two learned entity labels (FAQ);
   include casing and punctuation diversity (for example both proper-case and
   all-lowercase utterances) in the training set so the model generalizes across
   variations (Learn build/train guide).
3. Create a CLU project, import, **train**, then **deploy** (up to 10
   deployments per project; only successfully trained models can be assigned).
4. Point the app at prediction (below) and **verify** with test utterances that
   the expected top intent and entities come back.

Find remaining LUIS or QnA Maker calls in code with the
[API version scanner](../api-version-retirement.md).

## CLU and orchestration prediction

`POST {endpoint}/language/:analyze-conversations?api-version=<version>` with
`parameters.projectName` and `parameters.deploymentName` (both case-sensitive,
Learn). Common error responses (confirm against the caller's actual response
and REST reference):

| Response | Likely cause | Fix |
|---|---|---|
| `404 NotFound`, "The specified deployment cannot be found within the provided subscription" | Project or deployment name doesn't exist on this resource, or the model isn't deployed | Check names (case), deploy a trained model |
| `400 InvalidArgument`, "The input deploymentName is invalid" | `deploymentName` missing | Add it |
| `404` "Resource not found" with `api-version=2025-11-01` | That version is for `:analyze-text`, not `:analyze-conversations` | Use a supported conversations version (`2024-11-01` or `2023-04-01`) |

Deployed models also expire: CLU and orchestration models trained with
configuration `2022-09-01` stop serving after 2029-03-31 (Learn model
lifecycle); retrain on a newer configuration before then.

## Custom question answering

CQA needs a linked Azure AI Search resource that stores the question and answer
pairs and ranks them (Learn); the Search tier limits how many projects you can
publish. A project must be **deployed** before prediction. `POST
{endpoint}/language/:query-knowledgebases?projectName=<p>&deploymentName=production&api-version=2021-10-01`
typically returns `404 ProjectNotFound` when the project name does not exist or
is not deployed on that resource. Language Studio retires 2027-03-20; projects
and endpoints keep working (Learn).

**Verify:** a test question to the deployed project returns `200` with answers.

## Sources

- [LUIS migration to CLU](https://learn.microsoft.com/azure/ai-services/language-service/reference/migrate) | [CLU FAQ](https://learn.microsoft.com/azure/ai-services/language-service/conversational-language-understanding/faq) | [Build, train and deploy](https://learn.microsoft.com/azure/ai-services/language-service/conversational-language-understanding/how-to/build-train-deploy-model)
- [CLU project import schema](https://learn.microsoft.com/azure/ai-services/language-service/conversational-language-understanding/how-to/fail-over#import-to-a-new-project) | [Model lifecycle](https://learn.microsoft.com/azure/ai-services/language-service/concepts/model-lifecycle)
- [Question answering overview](https://learn.microsoft.com/azure/ai-services/language-service/question-answering/overview) | [Plan CQA resources](https://learn.microsoft.com/azure/ai-services/language-service/question-answering/concepts/plan) | [Bot Service LUIS and QnA Maker notes](https://learn.microsoft.com/azure/bot-service/bot-builder-concept-luis)
