#!/bin/bash
# discover_and_rank.sh
# Discovers available capacity for an Azure OpenAI model across all regions,
# cross-references with existing projects and subscription quota, and outputs a ranked table.
#
# Usage: ./discover_and_rank.sh <model-name> <model-version> [min-capacity]
# min-capacity is a nonnegative integer in K TPM (default: 0).
# Example: ./discover_and_rank.sh o3-mini 2025-01-31 200
#
# Output: Ranked table of regions with capacity, quota, project counts, and match status
# Exit codes: 0 = success, 2 = invalid minimum capacity; other failures propagate.

set -euo pipefail

MODEL_NAME="${1:?Usage: $0 <model-name> <model-version> [min-capacity]}"
MODEL_VERSION="${2:?Usage: $0 <model-name> <model-version> [min-capacity]}"
MIN_CAPACITY="${3-0}"
if [[ ! "$MIN_CAPACITY" =~ ^[0123456789]+$ ]]; then
  printf '%s\n' 'min-capacity must be a nonnegative integer.' >&2
  exit 2
fi

SUB_ID=$(az account show --query id -o tsv)

# Query model capacity across all regions (GlobalStandard SKU)
CAPACITY_JSON=$(az rest --method GET \
  --url "https://management.azure.com/subscriptions/${SUB_ID}/providers/Microsoft.CognitiveServices/modelCapacities" \
  --url-parameters api-version=2024-10-01 modelFormat=OpenAI modelName="$MODEL_NAME" modelVersion="$MODEL_VERSION" \
  2>/dev/null)

# Query all AI Services projects
PROJECTS_JSON=$(az rest --method GET \
  --url "https://management.azure.com/subscriptions/${SUB_ID}/providers/Microsoft.CognitiveServices/accounts" \
  --url-parameters api-version=2024-10-01 \
  --query "value[?kind=='AIServices'].{name:name, location:location}" \
  2>/dev/null)

# Get unique regions from capacity results for quota checking
REGIONS=$(printf '%s\n' "$CAPACITY_JSON" | jq -r '.value[] | select(.properties.skuName=="GlobalStandard" and .properties.availableCapacity > 0) | .location' | sort -u)

# Stream NUL-delimited JSON documents followed by region/quota pairs.
{
  printf '%s\0' "$CAPACITY_JSON" "$PROJECTS_JSON"
  while IFS= read -r region; do
    region=${region%$'\r'} # jq can emit CRLF on Windows.
    [[ -n "$region" ]] || continue
    usage_json=$(az cognitiveservices usage list --location "$region" --subscription "$SUB_ID" -o json 2>/dev/null || echo "[]")
    quota_avail=$(printf '%s\n' "$usage_json" | jq -r --arg name "OpenAI.GlobalStandard.$MODEL_NAME" \
      '[.[] | select(.name.value == $name)] | if length > 0 then .[0].limit - .[0].currentValue else 0 end')
    printf '%s\0' "$region" "${quota_avail:-0}"
  done <<< "$REGIONS"
} | python3 -c "$(cat <<'PY'
import json, sys

model_name, model_version, minimum = sys.argv[1:]
min_cap = int(minimum)
capacity_json, projects_json, *quota_fields, _ = sys.stdin.buffer.read().split(b'\0')
capacity = json.loads(capacity_json)
projects = json.loads(projects_json)
quota = {
    region.decode('utf-8'): json.loads(available)
    for region, available in zip(quota_fields[::2], quota_fields[1::2])
}

# Build capacity map (GlobalStandard only)
cap_map = {}
for item in capacity.get('value', []):
    props = item.get('properties', {})
    if props.get('skuName') == 'GlobalStandard' and props.get('availableCapacity', 0) > 0:
        region = item.get('location', '')
        cap_map[region] = max(cap_map.get(region, 0), props['availableCapacity'])

# Build project count map
proj_map = {}
proj_sample = {}
for p in (projects if isinstance(projects, list) else []):
    loc = p.get('location', '')
    proj_map[loc] = proj_map.get(loc, 0) + 1
    if loc not in proj_sample:
        proj_sample[loc] = p.get('name', '')

# Combine and rank
results = []
for region, cap in cap_map.items():
    meets = cap >= min_cap
    q = quota.get(region, 0)
    quota_ok = q > 0
    results.append({
        'region': region,
        'available': cap,
        'meets': meets,
        'projects': proj_map.get(region, 0),
        'sample': proj_sample.get(region, '(none)'),
        'quota': q,
        'quota_ok': quota_ok
    })

# Sort: meets target first, then quota available, then by project count, then by capacity
results.sort(key=lambda x: (-x['meets'], -x['quota_ok'], -x['projects'], -x['available']))

# Output
total = len(results)
matching = sum(1 for r in results if r['meets'])
with_quota = sum(1 for r in results if r['meets'] and r['quota_ok'])
with_projects = sum(1 for r in results if r['meets'] and r['projects'] > 0)

print(f'Model: {model_name} v{model_version} | SKU: GlobalStandard | Min Capacity: {min_cap}K TPM')
print(f'Regions with capacity: {total} | Meets target: {matching} | With quota: {with_quota} | With projects: {with_projects}')
print()
print(f'{"Region":<22} {"Available":<12} {"Meets Target":<14} {"Quota":<12} {"Projects":<10} {"Sample Project"}')
print('-' * 100)
for r in results:
    mark = 'YES' if r['meets'] else 'no'
    q_display = f'{r["quota"]}K' if r['quota'] > 0 else '0 (none)'
    print(f'{r["region"]:<22} {r["available"]}K{"":.<10} {mark:<14} {q_display:<12} {r["projects"]:<10} {r["sample"]}')
PY
)" "$MODEL_NAME" "$MODEL_VERSION" "$MIN_CAPACITY"
