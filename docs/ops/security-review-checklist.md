# Reckless defensive review checklist

Use local fixtures and mocked dependencies, with no real keys, funds, or network probes. Record the commit, check ID, expected and observed states, and whether coverage was verified. Do not attach raw headers, keys, payment tokens, or unreviewed response bodies.

| Check                          | Acceptance criterion                                                                                                                                                                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Audit runner and publication   | The app can request and schedule a run and read progress and reports. It cannot modify the privileged runner, imports, configuration, or published artifacts. The migration checklist verifies filesystem permissions independently of the score. |
| Effective inbound firewall     | A ruleset's existence isn't a pass. Report the evaluated host-input policy and its scope. Unsupported or unreadable policy is not verified; host-input checks do not prove cloud or forwarding policy.                                            |
| SSH                            | Evaluate effective settings in explicit representative connection contexts. Do not claim every conditional policy is covered by a defaults-only check.                                                                                            |
| Dependencies                   | Run dependency checks locally or as an unprivileged user with trusted configuration. The privileged scanner does not launch a package manager against the application checkout.                                                                   |
| Sessions and signed writes     | Non-admins and removed admins cannot act. Cookie writes require the page's custom header. Signed schedule writes authenticate the exact serialized body. Polling and writes under a valid session need no extra signer prompt.                    |
| Tip Jar privacy and URL policy | Public results omit held messages until approval. Keep URL scheme tests at both the rendering and outbound-request boundaries, with a mocked network for any fetch tests. Treat intended public Nostr data separately from admin-only data.       |
| Report and export              | Unknown or skipped checks aren't shown as passing. Reject or safely display malformed data, preserve redaction, and show concise expected and observed evidence where available.                                                                  |
| Recovery                       | File freshness is not proof of recovery. For any instance holding real data, record the date, scope, and result of a restore drill in an isolated environment. No backup or restore job is enabled by this checklist.                             |

## Separate gate before real sats

Do not infer validator or wallet readiness from the VPS audit score. Track bounded auction state, trusted validator identity and committed facts, independently held key shares, and demonstrated wallet recovery with the validator and wallet owners. This change does not alter chain rules or custody.
