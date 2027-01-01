# SQL Managed Identity Access

Grant Azure managed identities database permissions on Azure SQL with Entra authentication.

## Prerequisites

- Azure SQL Server with Entra ID admin configured
- App Service/Container App with system-assigned managed identity
- Your account is Entra ID admin on SQL Server; sign in with `az login`
- [Modern Go sqlcmd](https://github.com/microsoft/go-sqlcmd) on `PATH`
- An azd environment with `SQL_SERVER`, `SQL_DATABASE`, and either `SERVICE_WEB_NAME` or `SERVICE_API_NAME`

## Quick Grant

Copy the pre-built [Bash script](scripts/grant-and-migrate.sh) and [PowerShell script](scripts/grant-and-migrate.ps1) verbatim to your project's `scripts/` folder. On Linux or macOS, make the copied Bash script executable with `chmod +x ./scripts/grant-and-migrate.sh`. Run from the project root:

```bash
./scripts/grant-and-migrate.sh --grant-only
```

```powershell
.\scripts\grant-and-migrate.ps1 -GrantOnly
```

The scripts use `SERVICE_WEB_NAME` when set and otherwise use `SERVICE_API_NAME`. The selected name must be 2–60 ASCII letters, digits, or hyphens, and must start and end with a letter or digit. The scripts reject invalid names before issuing any SQL. Running without the grant-only option also applies EF Core migrations.

## Database Roles

| Role | Permissions | Use For |
|------|------------|---------|
| `db_datareader` | SELECT | Read-only queries |
| `db_datawriter` | INSERT, UPDATE, DELETE | CRUD operations |
| `db_ddladmin` | CREATE, ALTER, DROP schema | EF migrations |
| `db_owner` | Full control | Admin (use sparingly) |

The scripts grant the first three roles. Grant only `db_datareader` separately for read-only apps.

## Automate with azd Hook

Add a `postprovision` hook to `azure.yaml` at the project root:

```yaml
hooks:
  postprovision:
    posix:
      shell: sh
      run: ./scripts/grant-and-migrate.sh --grant-only
    windows:
      shell: pwsh
      run: ./scripts/grant-and-migrate.ps1 -GrantOnly
```

## Verification

Connect as the Entra admin, substituting your SQL server and database names. This command works in Bash and PowerShell:

```console
sqlcmd -S your-server.database.windows.net -d your-database --authentication-method ActiveDirectoryDefault -x -b
```

Run this query in the `sqlcmd` session:

```sql
SELECT dp.name AS UserName, dr.name AS RoleName
FROM sys.database_principals dp
JOIN sys.database_role_members drm ON dp.principal_id = drm.member_principal_id
JOIN sys.database_principals dr ON drm.role_principal_id = dr.principal_id
WHERE dr.name IN ('db_datareader', 'db_datawriter', 'db_ddladmin');
GO
```

Check that the application identity has the expected roles.

## Troubleshooting

| Error | Solution |
|-------|----------|
| "Cannot find the user" | Verify identity exists: `az webapp identity show` or `az containerapp identity show` |
| "Principal does not have permission" | Check you're Entra admin: `az sql server ad-admin list` |
| "Login failed for user" | Verify the managed identity is enabled and rerun the grant script |

## References

- [SQL Entra Authentication](sql-entra-auth.md)
- [EF Core Migrations](ef-migrations.md)
- [Post-Deployment Guide](post-deployment.md)
