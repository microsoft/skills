# Grant Azure SQL data-plane access to the managed identity AND apply EF Core migrations.
#
# USAGE: Copy this file to scripts/grant-and-migrate.ps1 in your project root and add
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
# OPTION: -GrantOnly grants access without running EF Core migrations.
# EXIT CODES: 0 = success, 1 = validation or command failure, 2 = invalid arguments.
#
# CONFIGURATION:
#   Set $AppProjectPath below to the path of your application project (.csproj directory)

param([switch]$GrantOnly)

if ($args.Count -ne 0) {
    Write-Error "Usage: .\grant-and-migrate.ps1 [-GrantOnly]"
    exit 2
}

$AppProjectPath = "src/api"  # Adjust to your project directory

# Load azd environment variables
$AzdEnvironment = azd env get-values
if ($LASTEXITCODE -ne 0) {
    Write-Error "Failed to read azd environment values."
    exit 1
}

foreach ($line in $AzdEnvironment) {
    if ([string]::IsNullOrEmpty($line)) { continue }
    $name, $value = $line.Split('=', 2)
    if ($null -eq $value) {
        Write-Error "Invalid azd environment entry."
        exit 1
    }
    if ($value.Length -ge 2 -and
        (($value.StartsWith('"') -and $value.EndsWith('"')) -or
         ($value.StartsWith("'") -and $value.EndsWith("'")))) {
        $value = $value.Substring(1, $value.Length - 2)
    }
    try {
        Set-Item -LiteralPath "env:$name" -Value $value -ErrorAction Stop
    }
    catch {
        Write-Error "Failed to load an azd environment entry."
        exit 1
    }
}

# Determine app identity name (App Service uses SERVICE_WEB_NAME, APIs use SERVICE_API_NAME)
$AppName = if ($env:SERVICE_WEB_NAME) { $env:SERVICE_WEB_NAME } else { $env:SERVICE_API_NAME }

if (-not $AppName) {
    Write-Error "Neither SERVICE_WEB_NAME nor SERVICE_API_NAME is set in azd environment."
    exit 1
}

if ($AppName -cnotmatch '\A[a-zA-Z0-9][a-zA-Z0-9-]{0,58}[a-zA-Z0-9]\z') {
    Write-Error "App name must be 2-60 ASCII letters, digits or hyphens, starting and ending with a letter or digit."
    exit 1
}

if (-not $env:SQL_SERVER -or -not $env:SQL_DATABASE) {
    Write-Error "SQL_SERVER and SQL_DATABASE must be set in azd environment."
    exit 1
}

$AppSqlLiteral = $AppName.Replace("'", "''")
$AppSqlIdentifier = $AppName.Replace(']', ']]')

# ─── Step 1: Grant SQL data-plane access ────────────────────────────────────
Write-Host "Granting SQL data-plane access to managed identity: $AppName"

$SqlQuery = @"
IF NOT EXISTS (SELECT * FROM sys.database_principals WHERE name = N'$AppSqlLiteral')
  CREATE USER [$AppSqlIdentifier] FROM EXTERNAL PROVIDER;

IF NOT EXISTS (
  SELECT 1 FROM sys.database_role_members drm
  JOIN sys.database_principals r ON drm.role_principal_id = r.principal_id
  JOIN sys.database_principals m ON drm.member_principal_id = m.principal_id
  WHERE r.name = 'db_datareader' AND m.name = N'$AppSqlLiteral'
)
  ALTER ROLE db_datareader ADD MEMBER [$AppSqlIdentifier];

IF NOT EXISTS (
  SELECT 1 FROM sys.database_role_members drm
  JOIN sys.database_principals r ON drm.role_principal_id = r.principal_id
  JOIN sys.database_principals m ON drm.member_principal_id = m.principal_id
  WHERE r.name = 'db_datawriter' AND m.name = N'$AppSqlLiteral'
)
  ALTER ROLE db_datawriter ADD MEMBER [$AppSqlIdentifier];

IF NOT EXISTS (
  SELECT 1 FROM sys.database_role_members drm
  JOIN sys.database_principals r ON drm.role_principal_id = r.principal_id
  JOIN sys.database_principals m ON drm.member_principal_id = m.principal_id
  WHERE r.name = 'db_ddladmin' AND m.name = N'$AppSqlLiteral'
)
  ALTER ROLE db_ddladmin ADD MEMBER [$AppSqlIdentifier];
"@

if (-not (Get-Command sqlcmd -ErrorAction SilentlyContinue)) {
    Write-Error "Install modern Go sqlcmd from https://github.com/microsoft/go-sqlcmd and add it to PATH."
    exit 1
}

sqlcmd `
  -S "$($env:SQL_SERVER).database.windows.net" `
  -d $env:SQL_DATABASE `
  --authentication-method ActiveDirectoryDefault `
  -x -b `
  -Q $SqlQuery
if ($LASTEXITCODE -ne 0) {
    Write-Error "sqlcmd failed to complete the SQL grant (exit code $LASTEXITCODE)."
    exit 1
}

Write-Host "SQL access granted successfully."

if ($GrantOnly) {
    exit 0
}

if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
    Write-Error "Install the .NET SDK and add dotnet to PATH before applying migrations."
    exit 1
}

# ─── Step 2: Apply EF Core migrations ───────────────────────────────────────
# Install dotnet-ef only when it is not already installed
$globalTools = dotnet tool list --global 2>$null
if ($LASTEXITCODE -ne 0) {
    throw "Failed to list globally installed .NET tools."
}
if (-not ($globalTools | Select-String -Pattern '^\s*dotnet-ef\s')) {
    dotnet tool install --global dotnet-ef
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to install dotnet-ef."
    }
}
$env:PATH += ";$env:USERPROFILE\.dotnet\tools"

$ConnectionString = "Server=tcp:$($env:SQL_SERVER).database.windows.net,1433;Database=$($env:SQL_DATABASE);Authentication=Active Directory Default;Encrypt=True;"

Write-Host "Applying EF Core migrations..."
try {
    Set-Location $AppProjectPath -ErrorAction Stop
}
catch {
    Write-Error "Failed to enter the application project directory: $_"
    exit 1
}
dotnet ef database update --connection $ConnectionString
if ($LASTEXITCODE -ne 0) {
    Write-Error "EF Core migrations failed with exit code $LASTEXITCODE."
    exit 1
}
Write-Host "Migrations applied successfully."
