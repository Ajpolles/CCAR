# Clinical Permission Bulk Selection

## Intent

Allow a Super Admin to select several active clinic staff accounts, select all accounts, and apply one clinical permission set to the selection.

## Design

- Add accessible account-selection checkboxes and a Select all/Clear selection control to the existing clinical access cards.
- Show a bulk permission form only when accounts are selected. Its initial permission values match the first selected account, and it warns when selected accounts currently differ.
- Require a reason, validate permission dependencies, and apply the update atomically on the server.
- Preserve the existing single-account controls and endpoint. Write per-account permission history and activity logs for bulk updates.

## Scope

No changes to authentication roles, the permission model, patient record access rules, or unrelated policy screens.
