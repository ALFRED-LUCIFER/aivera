// The AI feedback feature's API for other features (ADR-003): the controls beside an AI output, their controller and
// the subject ids (AIV-P1-126).
export { AiFeedback } from './components/AiFeedback.tsx';
export { proposalSubjectId, questionSubjectId, type FeedbackTarget, type FeedbackView } from './domain/feedback.ts';
export { useFeedbackController } from './hooks/useFeedbackController.ts';
