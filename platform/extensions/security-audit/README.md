# Security Audit plugin

An optional Plebeian plugin: a regular (daily, weekly or monthly), read-only security check-up whose findings each carry the answer and a prompt for your clanker. Admins add it from the Workshop; the outside check then runs with no install. See [docs/security-audit.md](../../../docs/security-audit.md) to install and [ADR-0060](../../../docs/adr/ADR-0060-workshop-and-security-audit.md) for the design.

| File                     | What it is                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `security_audit.py`      | The audit. Standard-library Python 3.8+, no installs. `--demo` draws a sample report.                                                     |
| `clanker_guide.py`       | Turns each finding into What it means, Fix it yourself and an Ask-your-clanker prompt.                                                    |
| `report/render.js`       | Draws the report. Plain JS with no dependencies, used by the admin page and the HTML report.                                              |
| `report/markdown.js`     | Turns a report into one Markdown checklist for a clanker, with secrets redacted.                                                          |
| `report/report.css`      | The report's styles, on the admin theme tokens.                                                                                           |
| `report/standalone.css`  | Page frame and theme tokens for the standalone HTML report.                                                                               |
| `test_security_audit.py` | Unit tests for the secrets scan, the ATT&CK tags and the hidden-footholds test: `python3 -m unittest test_security_audit` in this folder. |
| `manifest.ts`            | The extension manifest (`plebeian.security-audit`).                                                                                       |

Everything the plugin needs lives in this folder, apart from the two admin routes (`platform/server/http/securityAudit.ts`) and the page (`platform/web/routes/_admin-layout/admin/security.tsx`), so it can move into a napplet later.

Findings can carry `attack` (MITRE ATT&CK technique and mitigation IDs), `d3fend` and `owasp` (OWASP Top 10:2025) tags. They are IDs and short names we wrote, set in the `TAGS` table in `security_audit.py`; the audit never contacts MITRE. MITRE ATT&CK® and ATT&CK® are registered trademarks of The MITRE Corporation.
