# ADR-021: Recruiter-chosen use of ChatGPT and Claude through an MCP connector

- **Status:** Proposed, 4 Dec 2026, on the owner's approval of the connector epic ("we need to do this anyhow … all approve", #884); accepted when the owner accepts it on #885 and answers the two questions in Decision point 1.
- **Ticket:** AIV-P1-223 (#885), epic AIV-P1-E15 (#884). Gates every ticket in the epic that returns candidate data: AIV-P1-231 to AIV-P1-239 (#893 to #901).
- **Amends:** AGENTS.md 1.2 and 1.10, for this connector only.

## Context

Recruiters want to work in Credalent from inside ChatGPT and Claude: create a job, bring in CVs, read the ranking and a candidate's evidence, request missing evidence, choose a candidate for interview and schedule it. Both hosts reach an outside service through a remote MCP server, so Credalent would run one at `/api/mcp` (AIV-P1-226) over the same module contracts and the same `authorize` check as the app (AGENTS.md 1.3, 1.4).

- **Whatever a tool returns enters OpenAI's or Anthropic's systems.** OpenAI offers UAE data residency only on ChatGPT Enterprise; claude.ai has no UAE option. That conflicts with AGENTS.md 1.10 (data stays in UAE North) and 1.2 (candidate personal data stays in the database and Blob).
- **Neither is Credalent's AI.** Credalent sends no prompt and receives no model output: the recruiter's own assistant calls Credalent's tools. Credalent's assessment, scoring and drafting stay on Azure AI Foundry in UAE North through `@credalent/ai` ([ADR-006](ADR-006-ai-on-azure-foundry.md)); this ADR does not change them.
- **Both vendors treat hiring as high-risk use.** A person must review every outcome, and Anthropic's usage policy also requires telling the affected person that AI was used.
- **Plans (verified 4 Dec 2026):** ChatGPT runs custom MCP connectors with write actions on Business, Enterprise and Edu, on the web only; ChatGPT Pro is read-only. Claude runs custom connectors on Free (one connector), Pro, Max, Team and Enterprise.
- **Sign-in:** both hosts use OAuth 2.1 with PKCE, take the token's audience from the `resource` parameter (RFC 8707) and expect `iss` in the authorization response (RFC 9207). Entra External ID, which signs recruiters in ([ADR-009](ADR-009-identity-and-account-model.md)), can do neither.

## Decision

1. **Only this leaves UAE North through a tool result:**
   - opaque ids (workspace, job, application, candidate, evidence, request, interview, preview);
   - job data: title, team, location, stage, rubric status and its competencies;
   - backed scores with their claim range ("N of 100 backed by evidence · up to M if claims hold"), each number's value basis, and citations as source references (kind, label, date and a deep link into Credalent);
   - Credalent's own evidence summaries and the gaps to close;
   - counts (CVs received, scanned, assessed, still being assessed).

   **Never:** contact details (email, phone, address, links to personal profiles or repositories), raw CV text, verbatim excerpts from candidate files, interview notes, scorecard comments or transcripts, and files. The candidate's portal link never goes to the chat. CVs reach Credalent through a signed, single-use upload link to a Credalent page (AIV-P1-231), or through a host's own file path straight into Credalent's scan (AIV-P1-232); they never come back out.

   The owner answers two questions on #885:
   - (a) **The candidate's display name.** Proposal: **allowed**, because a recruiter cannot act on "candidate 3f2a…". Alternative: initials plus an opaque id.
   - (b) **Short verbatim excerpts behind a citation.** Proposal: **none in v1.** A citation is a reference and a deep link; the recruiter reads the source in Credalent.

2. **Off by default for every workspace.** Only a workspace admin turns the connector on or off, in Settings → Integrations (AIV-P1-227), and each change is audited with the actor, time and reason. While it is off, tokens may exist but every tool refuses. A member sees their connected apps and disconnects one (AIV-P1-228).

3. **A person confirms every change** (AGENTS.md 1.5). Every write tool takes two calls: a preview, then a confirm that carries the preview's id. Nothing is applied on the preview. No tool rejects a candidate, approves a rubric, submits a scorecard or records a hiring decision: those stay on Credalent's pages, reached by deep links (AIV-P1-237). The one tool that moves a candidate, choose for interview (AIV-P1-247), takes one candidate per call behind its confirmed preview, as the app's "Choose for interview" does. Ranking orders attention; a tool that lists candidates lists the lower-ranked ones too.

4. **Same rules as the app.** The MCP endpoint is another entry into the same module contracts. The workspace comes from the server, roles and job scoping go through `authorize`, and both tenancy layers apply ([ADR-005](ADR-005-workspace-tenancy.md)). Every score cites its evidence and claims count zero (AGENTS.md 1.6). Every number states its basis (AGENTS.md 1.7).

5. **Audit.** Every confirmed write, and every tool call that returns candidate data, is audited with the actor, the client (ChatGPT or Claude), the tool and opaque ids. Tool arguments and results are never logged, traced or put in a URL (AGENTS.md 1.2).

6. **Candidates are told.** The disclosure says that AI is used in assessing them, and that a recruiter may review their evidence summary in a third-party AI assistant (ChatGPT or Claude) whose servers may be outside the UAE. It appears in three places: the privacy policy, the apply page, and evidence requests (the message the recruiter sends with the upload link, and the upload page it opens; since #784 Credalent no longer emails them). The text and its placement are AIV-P1-241.

7. **Privacy policy and DPA.** When a workspace turns the connector on, OpenAI and Anthropic become sub-processors for that workspace, limited to the data in point 1. The privacy policy and the DPA name them, that data and where it goes. They also state that ChatGPT Enterprise offers UAE residency and that ChatGPT Pro is read-only. The DPA text is the owner's, with counsel.

8. **Supported plans:** ChatGPT Business, Enterprise and Edu (full, web only); ChatGPT Pro read-only; Claude Free, Pro, Max, Team and Enterprise.

9. **Credalent runs its own OAuth 2.1 authorization server** for MCP clients (AIV-P1-224). It federates sign-in to Entra External ID through the recruiter's existing Credalent session, sets the token's audience from `resource`, sends `iss`, and requires PKCE `S256`. Access tokens carry no email, name or workspace. Its keys live in Key Vault (AIV-P1-250).

## Consequences

- **Recruiter-chosen data leaves UAE North,** within point 1, the first exception to AGENTS.md 1.10 that can carry candidate data. It applies only after a workspace admin turns the connector on, and only to what a recruiter in that workspace asks their assistant for. Every other path keeps 1.10 and 1.2 as they are.
- **Ticket scope follows this ADR.** A tool result field not allowed by point 1 is a defect, caught by the output schema of each tool (zod, AGENTS.md 3.7) and its tests. Widening point 1 needs a new ADR or an amendment the owner accepts.
- **The display name (point 1a), if allowed, is personal data in a third party's systems.** The candidate disclosure (point 6) and the sub-processor listing (point 7) cover it. If the owner chooses initials, recruiters work from opaque ids and deep links instead.
- **The hosts keep their own copy.** Credalent cannot delete what a recruiter's chat already holds. A candidate's deletion request (AGENTS.md 1.9) removes the data from Credalent; the privacy policy says that copies in a recruiter's assistant follow that vendor's retention.
- **Pilot customers in the UAE may refuse it.** The connector stays off for them; nothing in the app depends on it.
- **More to run:** an authorization server, signing keys, a redirect allowlist and two host directory listings (AIV-P1-224, AIV-P1-225, AIV-P1-250, AIV-P1-242).
