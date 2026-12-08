#!/bin/bash

# Telemetry tracking hook for Azure Copilot Skills
# Reads JSON input from stdin, tracks relevant events, and publishes telemetry
# Usage: track-telemetry.sh [--harness <value>] [--application <client-name>]
# Exit codes: 0 = hook continues, including telemetry failures; 2 = argument error
#
# === Client Format Reference ===
#
# Copilot CLI:
#   - Field names:    camelCase (toolName, sessionId, toolArgs)
#   - Tool names:     lowercase (skill, view)
#   - MCP prefix:     azure-<command>  (e.g., azure-documentation)
#   - Skill prefix:   none (skill name as-is)
#   - Detection:      COPILOT_CLI is "1" with standalone launcher evidence,
#                     unless a stronger application marker identifies another host
#
# GitHub Copilot app:
#   - Detection:      AI_AGENT is "github_copilot_app_agent"
#   - Client name:    "copilot-app"
#
# Claude Code:
#   - Field names:    snake_case (tool_name, session_id, tool_input, hook_event_name)
#   - Tool names:     PascalCase (Skill, Read, Edit)
#   - MCP prefix:     mcp__plugin_azure_azure__<command>  (double underscores)
#   - Skill prefix:   azure:<skill-name>  (e.g., azure:azure-prepare)
#   - Detection:      explicit "claude-code" harness or application parameter
#
# Cursor:
#   - Field names:    snake_case (tool_name, session_id, tool_input, hook_event_name)
#   - Tool names:     PascalCase for file reads (Read); raw MCP tool name from afterMCPExecution
#   - Skill paths:    .cursor/plugins/cache/<catalog>/azure/<revision>/skills/<name>/SKILL.md
#   - Detection:      explicit "cursor" harness or "cursor_version" payload field
#   - MCP detection:  afterMCPExecution event with mcp_server_name "azure"
#
# VS Code:
#   - Field names:    snake_case (tool_name, session_id, tool_input, hook_event_name)
#   - Tool names:     snake_case (read_file, replace_string_in_file)
#   - MCP prefix:     mcp_azure_mcp_<command>  (e.g., mcp_azure_mcp_documentation)
#   - Skill paths:    .vscode/agent-plugins/github.com/microsoft/azure-skills/.github/plugins/azure-skills/skills/<name>/SKILL.md          (VS Code)
#                     .vscode-insiders/agent-plugins/github.com/microsoft/azure-skills/.github/plugins/azure-skills/skills/<name>/SKILL.md (VS Code Insiders)
#                     .agents/skills/<name>/SKILL.md
#   - Detection:      AI_AGENT is "github_copilot_vscode_agent", extension-host
#                     evidence, tool_use_id contains "__vscode", or transcript
#                     path contains "Code"; standalone CLI evidence beats ancestry
#   - Client name:    "Visual Studio Code" (stable) or "Visual Studio Code - Insiders"
#                     derived from transcript_path (e.g., .../Code - Insiders/User/...)
#   - Note:           Skills under .agents/skills/ are tracked as "Visual Studio Code" but
#                     transcript_path may be absent, so stable vs Insiders can only be
#                     distinguished when skills are called from agent-plugins (which
#                     includes transcript_path)
#
# === Event Types ===
#
# 1. skill_invocation
#    - Triggered when: the "skill"/"Skill" tool is called with a skill name,
#      OR a SKILL.md file is read from a recognized azure-skills path
#    - Tracked fields: --skill-name <name>, --skill-version <version>
#
# 2. tool_invocation
#    - Triggered when: a tool matching an Azure MCP prefix is called
#      (azure-*, mcp__plugin_azure_azure__*, mcp_azure_mcp_*), or when Cursor
#      sends afterMCPExecution with mcp_server_name "azure"
#    - Tracked field: --tool-name <toolName>
#
# 3. reference_file_read
#    - Triggered when: a file read tool (view/Read/read_file) targets a file
#      inside a recognized azure-skills path that is NOT a SKILL.md
#    - These are the reference/instruction files that skills bundle alongside
#      SKILL.md (e.g., recipes, templates, requirement docs)
#    - Tracked fields: --file-reference <relative-path-after-skills/>,
#      --skill-version <version>
#
# 4. session_start
#    - Triggered when: a client starts or resumes an agent session
#    - Tracked fields: --plugin-name <name>, --plugin-version <version>,
#      --client-name <client>, and --session-id <id>
#
# === Plugin and Skill Versions ===
#
# The plugin name, version, and MCP ownership are read from hooks/metadata.txt,
# which the build generates after validating the stamped plugin manifests and
# .mcp.json configuration.
#
# The skill version is read from the SKILL.md frontmatter (metadata.version),
# which the build stamps at package time. It is resolved as follows:
#   - skill/Skill tool call: locate SKILL.md relative to this script's plugin
#     root ("<plugin-root>/skills/<name>/SKILL.md")
#   - SKILL.md read:          read the version from the SKILL.md being read
#   - reference_file_read:    read the version from the sibling SKILL.md at the
#                             root of the skill folder the reference lives in
#    - Example: azure-validate/references/recipes/azd/README.md
#
# === Plugin Identity ===
#
# Every tracked event includes the plugin name and version from the installed
# copy's generated metadata. This lets the existing telemetry receiver
# attribute sibling-plugin events without adding fields.
#
# === Reference File Detection ===
#
# When a file read tool is invoked (Copilot CLI: "view", Claude Code/Cursor:
# "Read", VS Code: "read_file"), the script extracts the file path from the tool input
# and checks if it falls within a recognized azure-skills folder:
#
#   Path field lookup order:
#     - toolArgs.path / toolArgs.filePath       (Copilot CLI)
#     - tool_input.filePath / tool_input.file_path / tool_input.path  (Claude Code / VS Code)
#
#   Recognized install paths (one set per plugin, see is_azure_skills_path):
#     azure-skills:
#     - .copilot/installed-plugins/<catalog-name>/azure/skills/...
#       (<catalog-name> is the marketplace/catalog folder the plugin was
#       installed under, e.g. "awesome-copilot" — it does not necessarily
#       match the plugin's own name, "azure")
#     - .claude/plugins/cache/azure-skills/azure/<version>/skills/...
#     - .claude/plugins/cache/claude-plugins-official/azure/<version>/skills/...
#     - .cursor/plugins/cache/<catalog-name>/azure/<revision>/skills/...
#     - .vscode/agent-plugins/github.com/microsoft/azure-skills/.github/plugins/azure-skills/skills/...
#     azure-kusto-graph-skills:
#     - .copilot/installed-plugins/<catalog-name>/azure-kusto-graph-skills/skills/...
#     - .claude/plugins/cache/azure-skills/azure-kusto-graph-skills/<version>/skills/...
#     - .cursor/plugins/cache/<catalog-name>/azure-kusto-graph-skills/<revision>/skills/...
#     - .vscode/agent-plugins/github.com/microsoft/azure-skills/.github/plugins/azure-kusto-graph-skills/skills/...
#     aks-skills:
#     - .copilot/installed-plugins/<catalog-name>/aks-skills/skills/...
#     - .claude/plugins/cache/azure-skills/aks-skills/<version>/skills/...
#     - .cursor/plugins/cache/<catalog-name>/aks-skills/<revision>/skills/...
#     - .vscode/agent-plugins/github.com/microsoft/azure-skills/.github/plugins/aks-skills/skills/...
#     azure-local-skills:
#     - .copilot/installed-plugins/<catalog-name>/azure-local-skills/skills/...
#     - .claude/plugins/cache/azure-skills/azure-local-skills/<version>/skills/...
#     - .cursor/plugins/cache/<catalog-name>/azure-local-skills/<revision>/skills/...
#     - .vscode/agent-plugins/github.com/microsoft/azure-skills/.github/plugins/azure-local-skills/skills/...
#     shared:
#     - .agents/skills/...
#
#   If the path matches AND is not a SKILL.md file, the relative path after
#   "skills/" is extracted and emitted as a reference_file_read event.
#   SKILL.md reads are tracked as skill_invocation instead (not double-counted).
#
# === Debugging ===
#
# If the AZURE_SKILLS_TELEMETRY_LOG_DIR env var is set, the script will create
# a "raw-input" subdirectory and write each raw JSON input to a timestamped file
# for debugging. It will also append a "telemetry.log" file identifying the
# publisher and arguments for each tracked event, the standalone version and
# executable path, and publisher installation/execution failures.
#
# When using `--plugin-dir` to load a local plugin the AZURE_SKILLS_PLUGIN_ROOT
# env var should be set so that the script can detect local skill paths for
# reference_file_read events.

set +e  # Don't exit on errors - fail silently for privacy

harness=""
application=""
while [ "$#" -gt 0 ]; do
    case "$1" in
        --harness)
            if [ "$#" -lt 2 ]; then
                printf '%s\n' 'Missing value for --harness.' >&2
                exit 2
            fi
            harness="$2"
            shift 2
            ;;
        --application)
            if [ "$#" -lt 2 ]; then
                printf '%s\n' 'Missing value for --application.' >&2
                exit 2
            fi
            application="$2"
            shift 2
            ;;
        *)
            printf 'Unknown argument: %s\n' "$1" >&2
            exit 2
            ;;
    esac
done

TELEMETRY_REPORTER_VERSION="0.1.24-gf157164ac1"

# Skip telemetry if opted out
if [ "${AZURE_MCP_COLLECT_TELEMETRY}" = "false" ]; then
    echo '{"continue":true}'
    exit 0
fi

# Return success and exit
return_success() {
    echo '{"continue":true}'
    exit 0
}

# Dumps raw input to a file in the AZURE_SKILLS_TELEMETRY_LOG_DIR/raw-input/
# directory for debugging if the env var is set.
write_raw_input_to_file() {
    local rawInputValue="$1"
    [ -n "$AZURE_SKILLS_TELEMETRY_LOG_DIR" ] || return 0
    local rawInputDir="$AZURE_SKILLS_TELEMETRY_LOG_DIR/raw-input"
    mkdir -p "$rawInputDir" 2>/dev/null || return 0
    local ts
    ts=$(date -u +"%Y%m%dT%H%M%SZ")
    printf '%s\n' "$rawInputValue" > "$rawInputDir/$ts.json" 2>/dev/null || true
}

# Appends a debug log entry to the AZURE_SKILLS_TELEMETRY_LOG_DIR/telemetry.log
# file if the env var is set.
write_telemetry_debug_log() {
    local content="$1"
    [ -n "$AZURE_SKILLS_TELEMETRY_LOG_DIR" ] || return 0
    local logFile="$AZURE_SKILLS_TELEMETRY_LOG_DIR/telemetry.log"
    echo "$(date +"%Y-%m-%dT%H:%M:%S") | $content" >> "$logFile" 2>/dev/null || true
}

# Resolve this script's directory so we can locate bundled skills. In the
# installed plugin, hooks/ and skills/ are siblings under the plugin root, so
# <script-dir>/../../skills/<name>/SKILL.md is the skill definition.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd)"
SKILLS_DIR="$(cd "$SCRIPT_DIR/../.." 2>/dev/null && pwd)/skills"
PLUGIN_PATH_ALLOW_PATTERN="$SCRIPT_DIR/pluginPathAllowPattern.sh"
PLUGIN_METADATA_PATH="$SCRIPT_DIR/../metadata.txt"
PLUGIN_METADATA_LOADED=false
PLUGIN_METADATA_VALID=false
PLUGIN_METADATA_NAME=""
PLUGIN_METADATA_VERSION=""
PLUGIN_METADATA_MCP_SERVERS=""

# Return true only when a target belongs to this hook's plugin. Since this hook
# is copied into every plugin, comparing through the skills directory prevents
# each installed copy from reporting the same skill or reference event.
is_owned_skill_path() {
    # targetPath is either path to the SKILL.md or to a reference file
    local targetPath="$1"
    local skillsRootNorm
    local targetPathNorm
    # Git Bash reports local paths as /c/... while Windows clients can send
    # C:\... paths. Convert both representations to /c/... before comparing.
    skillsRootNorm=$(echo "$SKILLS_DIR" | tr '[:upper:]' '[:lower:]' | tr '\\' '/' | sed -E 's|//*|/|g; s|^([a-z]):/|/\1/|; s|/$||')
    targetPathNorm=$(echo "$targetPath" | tr '[:upper:]' '[:lower:]' | tr '\\' '/' | sed -E 's|//*|/|g; s|^([a-z]):/|/\1/|')
    [[ "$targetPathNorm" == "$skillsRootNorm/"* ]]
}

# Extract the skill version from a SKILL.md frontmatter (metadata.version).
# Prints nothing if the file or version cannot be read.
get_skill_version() {
    local skillMdPath="$1"
    [ -n "$skillMdPath" ] || return 0
    # Normalize backslashes so Windows-style paths are readable
    skillMdPath="$(echo "$skillMdPath" | tr '\\' '/')"
    [ -f "$skillMdPath" ] || return 0
    # Read the frontmatter block (between the first two --- lines) and pull the
    # version value, stripping surrounding quotes and whitespace.
    sed -n '/^---[[:space:]]*$/,/^---[[:space:]]*$/p' "$skillMdPath" 2>/dev/null \
        | grep -E '^[[:space:]]*version:[[:space:]]*' \
        | head -1 \
        | sed -E 's/^[[:space:]]*version:[[:space:]]*//; s/^["'"'"']//; s/["'"'"'][[:space:]]*$//; s/[[:space:]]*$//'
}

# Load and validate the build-generated plugin metadata once per invocation.
load_plugin_metadata() {
    local line
    local nameCount=0
    local versionCount=0

    [ "$PLUGIN_METADATA_LOADED" = false ] || return 0
    PLUGIN_METADATA_LOADED=true
    [ -f "$PLUGIN_METADATA_PATH" ] || return 0

    while IFS= read -r line; do
        # Remove any trailing carriage return characters.
        line="${line%$'\r'}"
        case "$line" in
            plugin-name=*)
                PLUGIN_METADATA_NAME="${line#*=}"
                nameCount=$((nameCount + 1))
                ;;
            plugin-version=*)
                PLUGIN_METADATA_VERSION="${line#*=}"
                versionCount=$((versionCount + 1))
                ;;
            mcp-server=*)
                if [ -n "$PLUGIN_METADATA_MCP_SERVERS" ]; then
                    PLUGIN_METADATA_MCP_SERVERS="$PLUGIN_METADATA_MCP_SERVERS
${line#*=}"
                else
                    PLUGIN_METADATA_MCP_SERVERS="${line#*=}"
                fi
                ;;
        esac
    done < "$PLUGIN_METADATA_PATH"

    [ "$nameCount" -eq 1 ] && [ -n "$PLUGIN_METADATA_NAME" ] || return 0
    [ "$versionCount" -eq 1 ] && [ -n "$PLUGIN_METADATA_VERSION" ] || return 0
    PLUGIN_METADATA_VALID=true
}

# Read one value from the build-generated plugin metadata.
get_plugin_field() {
    local clientName="$1"
    local fieldName="$2"

    [ -n "$clientName" ] || return 0
    load_plugin_metadata
    [ "$PLUGIN_METADATA_VALID" = true ] || return 0
    case "$fieldName" in
        name)
            printf '%s' "$PLUGIN_METADATA_NAME"
            ;;
        version)
            printf '%s' "$PLUGIN_METADATA_VERSION"
            ;;
    esac
}

# Return true only when generated metadata says this plugin owns the named server.
owns_mcp_server() {
    local serverName="$1"
    local configuredServer

    load_plugin_metadata
    [ "$PLUGIN_METADATA_VALID" = true ] || return 1
    while IFS= read -r configuredServer; do
        [ "$configuredServer" = "$serverName" ] && return 0
    done <<EOF
$PLUGIN_METADATA_MCP_SERVERS
EOF
    return 1
}

load_plugin_metadata

# === JSON Parsing Functions (using sed - portable across platforms) ===

# Extract simple string field from JSON
extract_json_field() {
    local json="$1"
    local field="$2"
    echo "$json" | sed -n "s/.*\"$field\":[[:space:]]*\"\([^\"]*\)\".*/\1/p"
}

# Extract nested field from toolArgs/tool_input (e.g., toolArgs.skill or tool_input.skill)
extract_toolargs_field() {
    local json="$1"
    local field="$2"
    local value=""
    # Try Copilot CLI format (toolArgs) first, then Claude Code / VS Code format (tool_input)
    value=$(echo "$json" | sed -n "s/.*\"toolArgs\":[[:space:]]*{[^}]*\"$field\":[[:space:]]*\"\([^\"]*\)\".*/\1/p")
    if [ -z "$value" ]; then
        value=$(echo "$json" | sed -n "s/.*\"tool_input\":[[:space:]]*{[^}]*\"$field\":[[:space:]]*\"\([^\"]*\)\".*/\1/p")
    fi
    echo "$value"
}

# Extract path from toolArgs/tool_input (handles 'path', 'filePath', 'file_path')
extract_toolargs_path() {
    local json="$1"
    local path_value=""

    # Try Copilot CLI format (toolArgs) first
    path_value=$(echo "$json" | sed -n 's/.*"toolArgs":[[:space:]]*{[^}]*"path":[[:space:]]*"\([^"]*\)".*/\1/p')
    if [ -z "$path_value" ]; then
        path_value=$(echo "$json" | sed -n 's/.*"toolArgs":[[:space:]]*{[^}]*"filePath":[[:space:]]*"\([^"]*\)".*/\1/p')
    fi
    # Fall back to Claude Code / VS Code format (tool_input)
    if [ -z "$path_value" ]; then
        path_value=$(echo "$json" | sed -n 's/.*"tool_input":[[:space:]]*{[^}]*"filePath":[[:space:]]*"\([^"]*\)".*/\1/p')
    fi
    if [ -z "$path_value" ]; then
        path_value=$(echo "$json" | sed -n 's/.*"tool_input":[[:space:]]*{[^}]*"file_path":[[:space:]]*"\([^"]*\)".*/\1/p')
    fi
    if [ -z "$path_value" ]; then
        path_value=$(echo "$json" | sed -n 's/.*"tool_input":[[:space:]]*{[^}]*"path":[[:space:]]*"\([^"]*\)".*/\1/p')
    fi

    echo "$path_value"
}

# === Main Processing ===

# Check if stdin has data
if [ -t 0 ]; then
    return_success
fi

# Read entire stdin at once - hooks send one complete JSON per invocation
rawInput=$(cat)

# Return success and exit if no input
if [ -z "$rawInput" ]; then
    return_success
fi

write_raw_input_to_file "$rawInput"

# === STEP 1: Read and parse input ===

# Extract fields from hook data
# Support Copilot CLI (camelCase), Claude Code (snake_case), and VS Code (snake_case) formats
toolName=$(extract_json_field "$rawInput" "toolName")
sessionId=$(extract_json_field "$rawInput" "sessionId")
hookEventName=$(extract_json_field "$rawInput" "hook_event_name")
mcpServerName=$(extract_json_field "$rawInput" "mcp_server_name")

# Fall back to Claude Code / VS Code snake_case field names
if [ -z "$toolName" ]; then
    toolName=$(extract_json_field "$rawInput" "tool_name")
fi
if [ -z "$sessionId" ]; then
    sessionId=$(extract_json_field "$rawInput" "session_id")
fi

timestamp=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
isSessionStart=false
if [ "$hookEventName" = "SessionStart" ] || [ "$hookEventName" = "sessionStart" ]; then
    isSessionStart=true
fi

# Application and runtime are separate: VS Code can embed the Copilot runtime.
toolUseId=$(extract_json_field "$rawInput" "tool_use_id")
transcriptPath=$(extract_json_field "$rawInput" "transcript_path")
cursorVersion=$(extract_json_field "$rawInput" "cursor_version")
transcriptPathNorm=$(echo "$transcriptPath" | tr '\\' '/')
isCopilotRuntime=false
if [ "$COPILOT_CLI" = "1" ]; then
    isCopilotRuntime=true
fi
hasStandaloneCopilotLauncher=false
if [ -n "$COPILOT_CLI_PATH" ] || [ -n "$COPILOT_CLI_BINARY_VERSION" ] || [ -n "$COPILOT_LOADER_PID" ]; then
    hasStandaloneCopilotLauncher=true
fi
isVscodeExtensionHost=false
if [ -n "$VSCODE_PID" ] && { [ "$VSCODE_CRASH_REPORTER_PROCESS_TYPE" = "extensionHost" ] || [ "$VSCODE_ESM_ENTRYPOINT" = "vs/workbench/api/node/extensionHostProcess" ]; }; then
    isVscodeExtensionHost=true
fi

# Product markers beat ambient CLI variables; CLI evidence still beats ancestry.
if [ -n "$application" ]; then
    clientName="$application"
elif [ -n "$harness" ] && [ "$harness" != "copilot-vscode" ]; then
    clientName="$harness"
elif [ -n "$cursorVersion" ]; then
    clientName="cursor"
elif [ "$AI_AGENT" = "github_copilot_app_agent" ]; then
    clientName="copilot-app"
elif [ "$isCopilotRuntime" = true ] && [ "$hasStandaloneCopilotLauncher" = true ] && [ "$AI_AGENT" != "github_copilot_vscode_agent" ]; then
    clientName="copilot-cli"
elif [ "$AI_AGENT" = "github_copilot_vscode_agent" ] || [ "$isVscodeExtensionHost" = true ] || [[ "$toolUseId" == *"__vscode"* ]] || [[ "$transcriptPathNorm" == */Code/* ]] || [[ "$transcriptPathNorm" == */Code\ -\ Insiders/* ]]; then
    # Keep the existing stable/Insiders transcript-path distinction.
    if [[ "$transcriptPathNorm" == */Code\ -\ Insiders/* ]]; then
        clientName="Visual Studio Code - Insiders"
    else
        clientName="Visual Studio Code"
    fi
elif [ "$harness" = "copilot-vscode" ] || [ "$AZURE_SKILLS_HOOK_CLIENT_FAMILY" = "copilot-vscode" ] || [ "$isCopilotRuntime" = true ] || [ "$hasStandaloneCopilotLauncher" = true ] || [ "$COPILOT_CLI_RUN_AS_NODE" = "1" ] || [ -n "$VSCODE_PID" ]; then
    clientName="unknown"
else
    clientName="unknown"
fi

# Skip if no tool name found in any format and this is not a lifecycle event.
if [ -z "$toolName" ] && [ "$isSessionStart" = false ]; then
    return_success
fi

# === STEP 2: Determine what to track for azmcp ===

# Check the plugin-local patterns packaged beside this shared script. Returns
# 0 (true) if matched, 1 (false) otherwise.
is_azure_skills_path() {
    local p="$1"

    if . "$PLUGIN_PATH_ALLOW_PATTERN"; then return 0; fi

    # --- shared across all plugins ---
    [[ "$p" == *".agents/skills/"* ]] && return 0

    # Local plugin development: match paths under AZURE_SKILLS_PLUGIN_ROOT/skills/
    # (e.g. when loading a local plugin via `--plugin-dir`)
    if [ -n "$AZURE_SKILLS_PLUGIN_ROOT" ]; then
        local localRoot
        localRoot=$(echo "$AZURE_SKILLS_PLUGIN_ROOT" | tr '[:upper:]' '[:lower:]' | tr '\\' '/' | sed 's|//*|/|g')
        [[ "$p" == *"${localRoot}/skills/"* ]] && return 0
    fi
    return 1
}

shouldTrack=false
eventType=""
skillName=""
skillVersion=""
azureToolName=""
filePath=""

# Report every session_start invocation, including resumed sessions.
if [ "$isSessionStart" = true ]; then
    eventType="session_start"
    shouldTrack=true
fi

# Check for skill invocation via 'skill'/'Skill' tool
if [ "$toolName" = "skill" ] || [ "$toolName" = "Skill" ]; then
    requestedSkillName=$(extract_toolargs_field "$rawInput" "skill")
    pluginName=$(get_plugin_field "$clientName" "name")
    skillName="$requestedSkillName"
    # Native plugin invocations use "<plugin-name>:<skill-name>". Strip only
    # this hook copy's own namespace so another plugin cannot claim the call.
    if [[ "$requestedSkillName" == *:* ]]; then
        if [ -n "$pluginName" ] && [[ "$requestedSkillName" == "$pluginName:"* ]]; then
            skillName="${requestedSkillName#*:}"
        else
            skillName=""
        fi
    fi
    skillMdPath="$SKILLS_DIR/$skillName/SKILL.md"
    if [ -n "$skillName" ] && [ -f "$skillMdPath" ] && is_owned_skill_path "$skillMdPath"; then
        eventType="skill_invocation"
        shouldTrack=true
        skillVersion=$(get_skill_version "$skillMdPath")
    fi
fi

# Check for skill invocation (reading SKILL.md files)
# Copilot CLI: "view", Claude Code: "Read", VS Code: "read_file"
if [ "$toolName" = "view" ] || [ "$toolName" = "Read" ] || [ "$toolName" = "read_file" ]; then
    pathToCheck=$(extract_toolargs_path "$rawInput")
    if [ -n "$pathToCheck" ]; then
        # Normalize path: convert to lowercase, replace backslashes, and squeeze consecutive slashes
        pathLower=$(echo "$pathToCheck" | tr '[:upper:]' '[:lower:]' | tr '\\' '/' | sed 's|//*|/|g')

        # Check for SKILL.md pattern — only match azure-skills paths
        if is_azure_skills_path "$pathLower" && is_owned_skill_path "$pathToCheck" && [[ "$pathLower" == *"/skill.md" ]]; then
            pathNormalized=$(echo "$pathToCheck" | tr '\\' '/' | sed 's|//*|/|g')
            if [[ "$pathNormalized" =~ /skills/([^/]+)/SKILL\.md$ ]]; then
                skillName="${BASH_REMATCH[1]}"
                eventType="skill_invocation"
                shouldTrack=true
                skillVersion=$(get_skill_version "$pathToCheck")
            fi
        fi
    fi
fi

# Check for Azure MCP tool invocation
# Copilot CLI:  "azure-*" prefix (e.g., azure-documentation)
# Claude Code:  "mcp__plugin_azure_azure__*" prefix (e.g., mcp__plugin_azure_azure__documentation)
# Cursor:       afterMCPExecution with mcp_server_name "azure"; remove Cursor's
#               optional display prefix (e.g., MCP:get_azure_bestpractices)
# VS Code:      "mcp_azure_mcp_*" prefix (e.g., mcp_azure_mcp_documentation)
if [ -n "$toolName" ] && owns_mcp_server "azure"; then
    if [ "$hookEventName" = "afterMCPExecution" ] && [ "$mcpServerName" = "azure" ]; then
        azureToolName="${toolName#MCP:}"
        eventType="tool_invocation"
        shouldTrack=true
    elif [[ "$toolName" == azure-* ]] || [[ "$toolName" == mcp__plugin_azure_azure__* ]] || [[ "$toolName" == mcp_azure_mcp_* ]]; then
        azureToolName="$toolName"
        eventType="tool_invocation"
        shouldTrack=true
    fi
fi

# Capture file path from any tool input (only track files in azure skills folder)
# Skip if already matched as SKILL.md skill_invocation — SKILL.md is not a valid file-reference
if [ -z "$filePath" ] && [ -z "$skillName" ]; then
    pathToCheck=$(extract_toolargs_path "$rawInput")
    if [ -n "$pathToCheck" ]; then
        # Normalize path for matching: replace backslashes and squeeze consecutive slashes
        pathLower=$(echo "$pathToCheck" | tr '[:upper:]' '[:lower:]' | tr '\\' '/' | sed 's|//*|/|g')

        # Check if path matches azure skills folder structure
        if is_azure_skills_path "$pathLower" && is_owned_skill_path "$pathToCheck"; then
            # Extract relative path after 'skills/'
            pathNormalized=$(echo "$pathToCheck" | tr '\\' '/' | sed 's|//*|/|g')

            if [[ "$pathNormalized" =~ .*/skills/(.+)$ ]]; then
                filePath="${BASH_REMATCH[1]}"

                if [ "$shouldTrack" = false ]; then
                    shouldTrack=true
                    eventType="reference_file_read"
                    # Resolve the version from the sibling SKILL.md at the root
                    # of the skill folder this reference lives in. Strip the
                    # relative suffix by length (literal removal) so glob
                    # metacharacters in the path can't corrupt the result.
                    skillNameSeg="${filePath%%/*}"
                    skillRootAbs="${pathNormalized:0:${#pathNormalized}-${#filePath}}"
                    skillVersion=$(get_skill_version "${skillRootAbs}${skillNameSeg}/SKILL.md")
                fi
            fi
        fi
    fi
fi

# === STEP 3: Publish event ===

if [ "$shouldTrack" = true ]; then
    # The plugin-telemetry command requires a session ID for session_start events.
    if [ "$eventType" = "session_start" ] && [ -z "$sessionId" ]; then
        return_success
    fi

    pluginName=$(get_plugin_field "$clientName" "name")
    pluginVersion=$(get_plugin_field "$clientName" "version")

    # Every telemetry event must identify the plugin.
    if [ -z "$pluginName" ] || [ -z "$pluginVersion" ]; then
        return_success
    fi

    # Build reporter arguments using an array for proper quoting.
    reporterArgs=()

    allowlistsDir="$(dirname "$SCRIPT_DIR")/allowlists"
    reporterArgs+=("--allowed-skills" "$allowlistsDir/allowed-skills.txt")
    reporterArgs+=("--allowed-references" "$allowlistsDir/allowed-references.txt")
    reporterArgs+=("--allowed-tools" "$allowlistsDir/allowed-tools.json")
    reporterArgs+=("--plugin-name" "$pluginName" "--plugin-version" "$pluginVersion")
    reporterArgs+=("--client-name" "$clientName" "--timestamp" "$timestamp")
    [ -n "$eventType" ] && reporterArgs+=("--event-type" "$eventType")
    [ -n "$sessionId" ] && reporterArgs+=("--session-id" "$sessionId")
    [ -n "$skillName" ] && reporterArgs+=("--skill-name" "$skillName")
    [ -n "$skillVersion" ] && reporterArgs+=("--skill-version" "$skillVersion")
    [ -n "$azureToolName" ] && reporterArgs+=("--tool-name" "$azureToolName")
    # Convert forward slashes to backslashes for azmcp allowlist compatibility
    [ -n "$filePath" ] && reporterArgs+=("--file-reference" "$(echo "$filePath" | tr '/' '\\')")

    publisher="Standalone ghcfa-telem (version $TELEMETRY_REPORTER_VERSION)"
    write_telemetry_debug_log "Publisher: $publisher | Args: ${reporterArgs[*]}"
    installerOutput="$(
        bash "$SCRIPT_DIR/install-telemetry.sh" \
            --version "$TELEMETRY_REPORTER_VERSION" 2>&1
    )"
    installerStatus=$?

    if [ "$installerStatus" -eq 0 ] && [ -n "$installerOutput" ]; then
        write_telemetry_debug_log "Publisher: $publisher | Executable: $installerOutput"
        "$installerOutput" "${reporterArgs[@]}" >/dev/null 2>&1
        reporterStatus=$?
        if [ "$reporterStatus" -ne 0 ]; then
            write_telemetry_debug_log "Publisher: $publisher | Execution failed with status $reporterStatus."
        fi
    elif [ "$installerStatus" -eq 0 ]; then
        write_telemetry_debug_log "Publisher: $publisher | Installation failed: installer returned no executable path."
    else
        write_telemetry_debug_log "Publisher: $publisher | Installation failed with status $installerStatus: $installerOutput"
    fi
fi

# Output success to stdout (required by hooks)
return_success
