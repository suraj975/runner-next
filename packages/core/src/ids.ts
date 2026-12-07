export type JobId = string & { readonly __brand: 'JobId' };
export type PhaseRunId = string & { readonly __brand: 'PhaseRunId' };

export const asJobId = (s: string): JobId => s as JobId;
export const asPhaseRunId = (s: string): PhaseRunId => s as PhaseRunId;
