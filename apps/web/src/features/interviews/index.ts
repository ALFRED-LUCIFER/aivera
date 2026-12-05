// The interviews feature's API for other features (ADR-003).
// Server only: a client hook exported beside it would pull the database into the browser bundle.
export { toInterviewRows } from './services/loadInterviews.ts';
// The candidate's invitation, checked and sent as the Schedule dialog sends it (AIV-P1-248, send_interview_invitation).
export { InvitationRefused, invitationFor, sendInvitation } from './services/invitationSend.ts';
