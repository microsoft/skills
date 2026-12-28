---
name: azure-advisor-actionability
description: "Get remediation instructions for a selected Azure Advisor recommendation on one or more selected resources. WHEN: fix a selected recommendation, remediate these resources, generate remediation commands or script. DO NOT USE FOR: unused-resource discovery, savings or deletion prevalidation (use azure-advisor-cost-optimization)."
license: MIT
metadata:
  author: Microsoft
  version: "1.0.3"
---

# Azure Advisor Actionability

## Quick reference

Present remediation for the customer to run; never execute without explicit confirmation. Require the `recommendationTypeId` GUID and the complete affected `resourceId` of every selected resource; reuse known values, ask for missing values, never guess.

| Scope | Rule |
|---|---|
| Recommendation types | Exactly one per run; ask the user to pick one if several are requested. |
| Resources | One or more explicitly selected full ARM resource IDs, all for that type, processed together in one run. |
| Remediation retrieval | One `advisor_remediation_get` call for the whole selection; never one call per resource. |

Get each `resourceId` from the user or an exact `advisor_recommendation_list` affected-resource record for the same recommendation type. Ask which resources if ambiguous; never use a recommendation instance ID. Never silently pick the first resource, add resources, drop duplicates without saying so, or truncate the selection.

## Workflow

1. Call `advisor_remediation_get` once with only `recommendationTypeId`, never `resourceId`, before generating guidance or substituting values. The response is recommendation-level and applies to every selected resource.
2. For `RemediationNotFound`, empty responses, or no usable remediation, state that Advisor remediation is unavailable for the whole selection. Retrieve relevant public Microsoft Learn documentation; ask for the recommendation description if unknown. If none is available, say so; never invent guidance. Report other tool errors without internals, not as empty results or per-resource successes.
3. Use only returned remediation or retrieved Learn guidance, including warnings and verification.
4. For each selected resource independently, substitute unambiguous placeholders from that resource's exact `resourceId` or confirmed context: subscription, resource group, resource names, full resource ID. Never copy another resource's values. Preserve and describe unresolved placeholders.
5. Preserve step order; separate Azure CLI and PowerShell.

For Advisor `guidance`, do not generate commands. For `hybrid` or `executable`, include every manual, decision, and command step in the order returned. In multi-resource responses, only put shared steps that can safely precede every resource's remediation sequence in the shared prose; keep resource-specific or interleaved steps with that resource's commands.

## Script requests

When the user asks for a script, honor the requested language: Azure CLI, PowerShell, or both (default). Include only the requested shell's commands and verification. In multi-resource responses, keep only shared prerequisites and warnings that can safely precede every resource sequence in the shared prose; preserve resource-specific and interleaved manual, decision, and command steps in order within each resource section. If the requested language has no returned commands, say it is unavailable; never substitute another language or invent commands.

## Final response

Label the source: "Guidance source: Azure Advisor remediation tool" or "Guidance source: publicly available Microsoft Learn documentation" with retrieved `learn.microsoft.com` citations. Never attribute fallback guidance to Advisor or claim execution.

For a single resource, return one remediation. For multiple resources:

1. Once: the source label and only shared prerequisites, manual or decision steps, and warnings that can safely precede every resource's remediation sequence, in prose only. Never include a command, inline code, or placeholder such as `<resourceId>` here, not even as an example.
2. One `### <resource-name>` section per selected resource, in selection order: its full `resourceId` and complete resource-specific remediation sequence in original order, including manual or decision steps interleaved with its resolved commands, verification, and any placeholders that stayed unresolved. Every command and verification command appears only here. Include exactly one section per selected resource; mark a resource unavailable rather than omitting it.
