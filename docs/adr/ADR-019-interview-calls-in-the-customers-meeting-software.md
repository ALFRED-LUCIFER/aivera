# ADR-019: Interview calls run in the customer's own meeting software; Credalent embeds no video

- **Status:** Proposed, 30 Nov 2026, on the owner's word that the interview call must cost Credalent nothing; accepted when the owner accepts it on #750.
- **Ticket:** AIV-P1-197 (#750), epic AIV-P1-E14 (#747). Follow-up: AIV-P1-198 (#751, Credalent creates the Teams meeting, ADR-020).

## Context

The live interview page (`/app/interviews/[interviewId]/live`, AIV-P1-196) keeps the interviewer's plan, check-offs, ratings and notes open during the call. The owner wants the whole interview to feel as if it stays in Credalent, Microsoft Teams first, and asked what it costs.

- **Embedding the call** in Credalent's page means Azure Communication Services (ACS): its calling SDK joins a Teams meeting from the browser. Every participant who joins through ACS is billed per minute (about $0.004 a participant-minute, basis: projection from Microsoft's list price, to verify before any use), Teams users included. A one-hour interview with both people on Credalent's page would cost about $0.48 (basis: projection).
- **The customer already pays** for Teams (or Google Meet or Zoom) for its staff, and a candidate joins a Teams meeting as a guest from a browser at no cost.
- Recruiters sign in to Credalent with email and password or Google through Entra External ID ([ADR-009](ADR-009-identity-and-account-model.md)), not with their company Microsoft account, so their Teams cannot be reached from the sign-in itself.

## Decision

1. **The call runs in the customer's own meeting software, in its own window.** Credalent embeds no video and runs no media: no ACS, no recording, no audio or video stored.
2. **An interview stores its meeting link** (`interviews.interview.meeting_url`): an https link whose host is exactly `teams.microsoft.com`, `teams.live.com`, `meet.google.com`, `zoom.us` or a subdomain of `zoom.us`, with no user information or port, at most 2,000 characters (`meetingUrlSchema` in `@credalent/interviews`). Admins and recruiters on the job set, change or remove it, when scheduling or later; each change is audited (`interview.meeting_link_set`, `interview.meeting_link_removed`) with the tool's name, never the link.
3. **The live page opens the link** in a new window ("Join the call in Teams", "in Google Meet" or "in Zoom", `rel="noopener noreferrer"`), and keeps the page beside it. With no link it says so and points to the calendar invitation.
4. **The link is treated like personal data** (AGENTS.md 1.2): it stays in the database, never in a log, event, audit value, error text or telemetry span. Only admins, recruiters and the interview's interviewer read it; anyone else (a hiring owner) learns only that a link for a named tool is saved.

## Consequences

- **Cost to Credalent: $0** for the call (basis: no Credalent service runs during it). The customer's own licences carry it.
- **Trade-off: two windows.** The video is not inside Credalent's page. Embedding stays possible later through ACS, under a new ADR that accepts its per-minute cost.
- **Credalent sees nothing of the call itself:** not who joined or when. A call timeline and timing from when the call connects are not possible; the live page shows no clock (AIV-P1-196).
- The candidate receives the link through the invitation (AIV-P1-199, #752), not from this ticket.
- Creating the meeting automatically from the recruiter's own Teams account needs a multi-tenant app registration in a workforce tenant and the customer admin's consent: AIV-P1-198 (#751), ADR-020.
