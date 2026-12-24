#!/bin/bash
# Grant Azure SQL data-plane access to the managed identity AND apply EF Core migrations.
#
# USAGE: Copy this file to scripts/grant-and-migrate.sh in your project root and add
#        a postprovision hook in azure.yaml:
#
#   hooks:
#     postprovision:
#       posix:
#         shell: sh
#         run: ./scripts/grant-and-migrate.sh
#       windows:
#         shell: pwsh
#         run: ./scripts/grant-and-migrate.ps1
#
# ENVIRONMENT VARIABLES (sourced from azd env):
#   SQL_SERVER           - SQL server name (without .database.windows.net)
#   SQL_DATABASE         - Database name
#   SERVICE_WEB_NAME     - App Service name (used when set, takes priority)
#   SERVICE_API_NAME     - API service name (fallback when SERVICE_WEB_NAME is not set)
#
# PREREQUISITE: Modern Go sqlcmd on PATH.
# OPTION: --grant-only grants access without running EF Core migrations.
# EXIT CODES: 0 = success, 1 = validation or command failure, 2 = invalid arguments.
#
# CONFIGURATION:
#   Set APP_PROJECT_PATH below to the path of your application project (.csproj directory)

set -e

APP_PROJECT_PATH="src/api"  # Adjust to your project directory

if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != "--grant-only" ]; }; then
  echo "Usage: $0 [--grant-only]" >&2
  exit 2
fi

# Safely load azd environment variables without eval
if ! AZD_ENV=$(azd env get-values); then
  echo "ERROR: Failed to read azd environment values." >&2
  exit 1
fi

while IFS= read -r line; do
  line=${line%$'\r'}
  [ -n "$line" ] || continue
  if [[ "$line" != *=* ]]; then
    echo "ERROR: Invalid azd environment entry." >&2
    exit 1
  fi
  key=${line%%=*}
  value=${line#*=}
  case "$value" in
    \"*\") value=${value#\"}; value=${value%\"} ;;
    \'*\') value=${value#\'}; value=${value%\'} ;;
  esac
  if ! export -- "$key=$value"; then
    exit 1
  fi
done <<< "$AZD_ENV"

# Determine app identity name (App Service uses SERVICE_WEB_NAME, APIs use SERVICE_API_NAME)
APP_NAME=${SERVICE_WEB_NAME:-${SERVICE_API_NAME:-}}

if [ -z "$APP_NAME" ]; then
  echo "ERROR: Neither SERVICE_WEB_NAME nor SERVICE_API_NAME is set in azd environment." >&2
  exit 1
fi

if [[ ${#APP_NAME} -lt 2 || ${#APP_NAME} -gt 60 ||
      "$APP_NAME" == *[!abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-]* ||
      "$APP_NAME" == -* || "$APP_NAME" == *- ]]; then
  echo "ERROR: App name must be 2-60 ASCII letters, digits or hyphens, starting and ending with a letter or digit." >&2
  exit 1
fi

if [ -z "${SQL_SERVER:-}" ] || [ -z "${SQL_DATABASE:-}" ]; then
  echo "ERROR: SQL_SERVER and SQL_DATABASE must be set in azd environment." >&2
  exit 1
fi

APP_SQL_LITERAL=${APP_NAME//\'/\'\'}
APP_SQL_IDENTIFIER=${APP_NAME//\]/\]\]}

# ─── Step 1: Grant SQL data-plane access ────────────────────────────────────
echo "Granting SQL data-plane access to managed identity: $APP_NAME"

# The rdbms-connect Azure CLI extension does not support Azure SQL.
if ! command -v sqlcmd >/dev/null 2>&1; then
  echo "ERROR: Install modern Go sqlcmd from https://github.com/microsoft/go-sqlcmd and add it to PATH." >&2
  exit 1
fi

if ! sqlcmd \
  -S "${SQL_SERVER}.database.windows.net" \
  -d "$SQL_DATABASE" \
  --authentication-method ActiveDirectoryDefault \
  -x -b \
  -Q "
    IF NOT EXISTS (SELECT * FROM sys.database_principals WHERE name = N'$APP_SQL_LITERAL')
      CREATE USER [$APP_SQL_IDENTIFIER] FROM EXTERNAL PROVIDER;

    IF NOT EXISTS (
      SELECT 1 FROM sys.database_role_members drm
      JOIN sys.database_principals r ON drm.role_principal_id = r.principal_id
      JOIN sys.database_principals m ON drm.member_principal_id = m.principal_id
      WHERE r.name = 'db_datareader' AND m.name = N'$APP_SQL_LITERAL'
    )
      ALTER ROLE db_datareader ADD MEMBER [$APP_SQL_IDENTIFIER];

    IF NOT EXISTS (
      SELECT 1 FROM sys.database_role_members drm
      JOIN sys.database_principals r ON drm.role_principal_id = r.principal_id
      JOIN sys.database_principals m ON drm.member_principal_id = m.principal_id
      WHERE r.name = 'db_datawriter' AND m.name = N'$APP_SQL_LITERAL'
    )
      ALTER ROLE db_datawriter ADD MEMBER [$APP_SQL_IDENTIFIER];

    IF NOT EXISTS (
      SELECT 1 FROM sys.database_role_members drm
      JOIN sys.database_principals r ON drm.role_principal_id = r.principal_id
      JOIN sys.database_principals m ON drm.member_principal_id = m.principal_id
      WHERE r.name = 'db_ddladmin' AND m.name = N'$APP_SQL_LITERAL'
    )
      ALTER ROLE db_ddladmin ADD MEMBER [$APP_SQL_IDENTIFIER];
  "; then
  echo "ERROR: sqlcmd failed to complete the SQL grant." >&2
  exit 1
fi

echo "SQL access granted successfully."

if [ "$#" -eq 1 ]; then
  exit 0
fi

# ─── Step 2: Apply EF Core migrations ───────────────────────────────────────
# Install dotnet-ef only when it is not already installed (no-op when already present)
if ! GLOBAL_TOOLS=$(dotnet tool list --global); then
  echo "ERROR: Failed to list globally installed .NET tools." >&2
  exit 1
fi
if ! grep -q '^[[:space:]]*dotnet-ef[[:space:]]' <<< "$GLOBAL_TOOLS"; then
  if ! dotnet tool install --global dotnet-ef; then
    echo "ERROR: Failed to install dotnet-ef." >&2
    exit 1
  fi
fi
export PATH="$PATH:$HOME/.dotnet/tools"

CONNECTION_STRING="Server=tcp:${SQL_SERVER}.database.windows.net,1433;Database=${SQL_DATABASE};Authentication=Active Directory Default;Encrypt=True;"

echo "Applying EF Core migrations..."
cd -- "$APP_PROJECT_PATH" || exit 1
if ! dotnet ef database update --connection "$CONNECTION_STRING"; then
  echo "ERROR: EF Core migrations failed." >&2
  exit 1
fi
echo "Migrations applied successfully."
