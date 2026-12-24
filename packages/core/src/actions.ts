import type { OperatorCommand } from './commands.js';
import type { JobState } from './schemas.js';
import { templateFor } from './templates.js';
import { awaitsOperatorCheck } from './reducer.js';
import { ATTACHABLE, PREVIEWABLE, canAsk, canContinue, canReadPrComments, canSendBackToFix, hasPlanToUpdate } from './decide.js';

export type ActionName = Exclude<OperatorCommand['type'], 'createJob'>;

export function allowedActions(state: JobState): ActionName[] {
  if (canAsk(state)) return ['message'];
  const preview: ActionName[] = [];
  // Which app can start or stop is read from `previews` by the caller.
  if (PREVIEWABLE.includes(state.status)) preview.push('previewStart');
  if (Object.keys(state.previews).length > 0) preview.push('previewStop');
  if (state.terminal) return ['detach', 'message', 'configure', 'cancel', ...preview];
  const out: ActionName[] = ['message', 'configure', 'rewind', 'cancel'];
  if (['running', 'queued', 'preflight'].includes(state.status)) out.push('pause');
  if (state.status === 'paused') out.push('resume');
  if (ATTACHABLE.includes(state.status)) out.push('attach');
  if (state.status === 'waiting' && !(state.gate === 'plan' && state.replying)) out.push('decideGate');
  if (state.status === 'needs_input') out.push('retry');
  if (state.status === 'waiting' && state.gate === 'plan') out.push('addTicket');
  if (awaitsOperatorCheck(state)) out.push('skipUiCheck');
  if (canContinue(state)) out.push('continueJob');
  if (canReadPrComments(state)) out.push('readPrComments');
  if (canSendBackToFix(state) && templateFor(state).phases.some(p => p.id === 'implementation')) out.push('sendBackToFix');
  if (canSendBackToFix(state) && hasPlanToUpdate(templateFor(state))) out.push('updatePlan');
  if (state.pendingQuestionId !== null && state.askedBack === null) {
    out.push('answer');
    if (!state.pendingQuestionSite) out.push('askBack');
  }
  if (state.planRevision >= 1 && templateFor(state).phases.some(p => p.id === 'plan')) out.push('revisePlan');
  return [...out, ...preview];
}
