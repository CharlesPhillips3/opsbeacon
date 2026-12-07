# SLA policy

| Priority | First response | Resolution |
|---|---|---|
| P1 Critical | 15 min | 4 h |
| P2 High | 1 h | 8 h |
| P3 Medium | 4 h | 24 h |
| P4 Low | 8 h | 3 days |

- **First response** = the first comment or update from a person (bots don't count).
- **Waiting on the client pauses the resolution clock.** Set the ticket to *Waiting* when the
  ball is in their court; switch it back when they reply.
- **Business hours** (optional): turn on in *Settings → SLA & hours*. P1 stays 24x7 unless you
  change it. Holidays don't count.
- The monitor labels missed targets `sla:breached` and leaves a note on the ticket.
- Resolved tickets with no activity for 3 days close automatically.
