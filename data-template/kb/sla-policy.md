# SLA policy

| Priority | First response | Resolution |
|---|---|---|
| P1 Critical | 15 min | 4 h |
| P2 High | 1 h | 8 h |
| P3 Medium | 4 h | 24 h |
| P4 Low | 8 h | 3 days |

- Clocks run 24x7 from ticket creation.
- First response = first comment from a person (bots don't count).
- The monitor workflow labels breached tickets `sla:breached` and leaves a note.
- Edit the targets in `config.json` → `sla`.
