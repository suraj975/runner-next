import { z } from 'zod';
import { CommentAnswerSchema, DomainSchema, LessonTextSchema, PlanSchema, type PhaseDef } from '@runner-next/core';

export { PlanSchema };
import type { PhaseTool } from '@runner-next/providers';
import { InstallPackagesSchema, type InstallPackagesInput } from './install-packages.js';

/** A submission the sink refuses for a reason the agent can fix; it goes back to the agent as the tool's answer. */
export class SubmitRejected extends Error {}

export interface PhaseToolSink {
  submitOutput(output: string, content: string): Promise<void>;
  /** The operator's answer, or what to tell the agent when they asked back first (plan 75); `reply` explains what they asked back last. */
  askOperator(question: string, options: string[], reply?: string): Promise<string | { askedBack: string }>;
  validateFindings?(v: FindingValidation): Promise<void>;
  /** Sends a lesson proposal to the control plane; false when the same lesson is already there. */
  proposeLesson?(p: { text: string; source: 'answer' | 'sent_back'; why: string }): Promise<boolean>;
  /** Asks the operator to allow a site and waits; `already` when the job may reach it now. */
  /** Adds or upgrades packages with the repository's package manager; only write phases get it (plan 45). */
  installPackages?(input: InstallPackagesInput): Promise<{ ok: boolean; text: string }>;
  /** Offers the operator Send to fix with this line under the chat reply; the text says what came of it (plan 46). */
  offerFix?(change: string, kind: 'fix' | 'plan'): Promise<string>;
  requestDomain?(host: string, why: string): Promise<'allowed' | 'refused' | 'already' | 'in_reply'>;
  /** Asks the operator's Chrome to look at a page or act on it, and waits for the answer (plans 52 and 57). */
  askBrowser?(url: string, question: string): Promise<string>;
}

export const AskBrowserSchema = z.object({
  url: z.string().url().max(2000).describe('The page to open, with its full address'),
  question: z.string().trim().min(1).max(1000).describe('What to find out or do on it, in plain words'),
}).strict();

export const OfferFixSchema = z.object({
  change: z.string().trim().min(1).max(300).describe('One line: what to change, as you and the operator agreed it'),
  kind: z.enum(['fix', 'plan']).default('fix').describe('fix: what was built is wrong. plan: the plan or the analysis missed something the work needs'),
}).strict();

export const RequestDomainSchema = z.object({
  host: DomainSchema.describe('The host name only, such as registry.npmjs.org'),
  why: z.string().min(1).max(500).describe('What failed or what you need from it, in one line'),
}).strict();

export const ProposeLessonSchema = z.object({
  lesson: LessonTextSchema.describe('The rule in one line, as later jobs on this repository should read it'),
  source: z.enum(['answer', 'sent_back']).describe('answer: from the operator\'s answer to your question; sent_back: from what the operator asked when sending the job back'),
  why: z.string().min(1).max(1000).describe('What happened: the question and answer, or what the operator asked'),
}).strict();

export const LESSON_HINT = 'If this answer is a rule for every future ticket on this repository, not only this one, also call `propose_lesson` '
  + 'with it in one line; the operator decides whether later jobs get it. Most answers are about this ticket only: then do not.';

export const FindingValidationSchema = z.object({
  results: z.array(z.object({
    index: z.number().int().nonnegative(),
    status: z.enum(['confirmed', 'rejected']),
    evidence: z.string().min(1),
  }).strict()).min(1),
}).strict();

export type FindingValidation = z.infer<typeof FindingValidationSchema>;

export const ImplementationReportSchema = z.object({
  steps: z.array(z.object({ title: z.string().min(1), status: z.enum(['done', 'partial', 'skipped']), note: z.string() }).strict()),
  deviations: z.array(z.string()),
  /** One entry per plan acceptance criterion, in plan order, with what shows it is met. */
  acceptance: z.array(z.object({
    criterion: z.string().min(1),
    status: z.enum(['met', 'partly', 'not_met']),
    evidence: z.string().min(1),
  }).strict()).default([]),
  /** One answer per operator comment the job was sent back with. */
  operatorComments: z.array(CommentAnswerSchema).default([]),
  /** The tests added or changed and the commands run; why none, when none was added (plan 49). */
  tests: z.object({
    added: z.array(z.string().min(1)),
    ran: z.array(z.string().min(1)),
    noneAddedBecause: z.string().min(1).optional(),
  }).strict().refine(t => t.added.length > 0 || t.noneAddedBecause, { message: 'no test added or changed: say why in noneAddedBecause', path: ['noneAddedBecause'] }),
  /** Skill instructions the agent did not follow, and why. */
  setAside: z.array(z.object({ skill: z.string().min(1), why: z.string().min(1) }).strict()).default([]),
}).strict();

export const ReviewSchema = z.object({
  verdict: z.enum(['approve', 'request_changes']),
  findings: z.array(z.object({
    severity: z.enum(['critical', 'high', 'medium', 'low']),
    file: z.string().min(1),
    line: z.number().int().positive().optional(),
    message: z.string().min(1),
  }).strict()),
  /** The reviewer's own check of each plan acceptance criterion against the diff, in plan order. */
  acceptance: z.array(z.object({
    criterion: z.string().min(1),
    status: z.enum(['met', 'not_met', 'not_checked']),
    note: z.string(),
  }).strict()).default([]),
}).strict().refine(r => r.verdict === 'approve' || r.findings.length > 0, { message: 'request_changes needs at least one finding', path: ['findings'] });

export const AskOperatorSchema = z.object({
  question: z.string().min(1), options: z.array(z.string()),
  reply: z.string().trim().min(1).max(4000).optional().describe('Only when the operator asked back about your last question: your explanation to them, in plain words'),
}).strict();

/** What the UI check agent reports; screenshots are file names the browser saved in this check's folder. */
export const UiCheckReportSchema = z.object({
  url: z.string().url().describe('The page the check started from'),
  summary: z.string().describe('One or two sentences: what passed and what did not'),
  criteria: z.array(z.object({
    criterion: z.string().min(1).describe('The acceptance criterion, copied exactly'),
    app: z.string().min(1).optional().describe('The name of the app you checked this criterion on, when the task lists several apps'),
    status: z.enum(['passed', 'failed', 'not_checked', 'code_level']),
    observed: z.string().describe('What you saw in the browser'),
    carried: z.boolean().optional().describe('true when you did not check this criterion again and kept the last check\'s result; say why in observed'),
    screenshots: z.array(z.string().min(1)).default([]).describe('File names of the screenshots that show this criterion, as the screenshot tool reported them, for example page-2026-11-25T10-00-00-000Z.png'),
  }).strict()).min(1),
}).strict();

export type Plan = z.infer<typeof PlanSchema>;
export type Review = z.infer<typeof ReviewSchema>;

export const OUTPUT_TOOLS: Record<string, { tool: string; description: string; schema: z.ZodTypeAny; ack: string }> = {
  plan: {
    tool: 'submit_plan', schema: PlanSchema, ack: 'Plan recorded. End your turn now.',
    description: 'Submit the implementation plan. This is the only way to complete the analysis phase.',
  },
  implementation_report: {
    tool: 'submit_implementation_report', schema: ImplementationReportSchema, ack: 'Report recorded. End your turn now.',
    description: 'Report what was done for each plan step and any deviations. This is the only way to complete the implementation phase.',
  },
  review: {
    tool: 'submit_review', schema: ReviewSchema, ack: 'Review recorded. End your turn now.',
    description: 'Submit the review verdict with findings. This is the only way to complete the review phase.',
  },
  ui_check: {
    tool: 'submit_ui_check', schema: UiCheckReportSchema, ack: 'UI check recorded. End your turn now.',
    description: 'Report the browser check of each acceptance criterion with what you saw and your screenshots. This is the only way to complete the UI check phase.',
  },
};

const issues = (e: z.ZodError) => e.issues.map(i => `${i.path.join('.') || '(input)'}: ${i.message}`).join('\n');

export function buildPhaseTools(phase: PhaseDef, sink: PhaseToolSink): { tools: PhaseTool[]; submitted: Set<string> } {
  const submitted = new Set<string>();
  const tools: PhaseTool[] = [];
  for (const output of phase.outputs) {
    const def = OUTPUT_TOOLS[output];
    if (!def) continue;
    tools.push({
      name: def.tool,
      description: def.description,
      schema: def.schema,
      async handler(input) {
        const parsed = def.schema.safeParse(input);
        if (!parsed.success) return { ok: false, text: `Invalid input, correct it and call ${def.tool} again:\n${issues(parsed.error)}` };
        try {
          await sink.submitOutput(output, JSON.stringify(parsed.data));
        } catch (e) {
          if (e instanceof SubmitRejected) return { ok: false, text: `${e.message}\nCorrect it and call ${def.tool} again.` };
          throw e;
        }
        submitted.add(output);
        return { ok: true, text: def.ack };
      },
    });
  }
  if (phase.outputs.includes('review') && sink.validateFindings) {
    const validate = sink.validateFindings.bind(sink);
    tools.push({
      name: 'validate_findings',
      description: 'Only when the runner asks: record whether each listed blocking finding is confirmed or rejected after re-checking the code, with the evidence.',
      schema: FindingValidationSchema,
      async handler(input) {
        const parsed = FindingValidationSchema.safeParse(input);
        if (!parsed.success) return { ok: false, text: `Invalid input, correct it and call validate_findings again:\n${issues(parsed.error)}` };
        await validate(parsed.data);
        return { ok: true, text: 'Validation recorded. End your turn now.' };
      },
    });
  }
  const proposeLesson = sink.proposeLesson?.bind(sink);
  tools.push({
    name: 'ask_operator',
    description: 'Ask the human operator a question you cannot answer from the code. Blocks until they answer. They may ask back first: then call it again with your explanation in `reply`.',
    schema: AskOperatorSchema,
    async handler(input) {
      const parsed = AskOperatorSchema.safeParse(input);
      if (!parsed.success) return { ok: false, text: issues(parsed.error) };
      const answer = await sink.askOperator(parsed.data.question, parsed.data.options, parsed.data.reply);
      if (typeof answer !== 'string') return { ok: true, text: answer.askedBack };
      return { ok: true, text: proposeLesson ? `${answer}\n\n${LESSON_HINT}` : answer };
    },
  });
  const installPackages = sink.installPackages?.bind(sink);
  if (installPackages && phase.access === 'write') {
    tools.push({
      name: 'install_packages',
      description: 'Add or upgrade npm packages in the working copy, with the repository\'s package manager (npm, pnpm or yarn). The runner runs the install; package.json and the lockfile change with your work.',
      schema: InstallPackagesSchema,
      async handler(input) {
        const parsed = InstallPackagesSchema.safeParse(input);
        if (!parsed.success) return { ok: false, text: `Invalid input, correct it and call install_packages again:\n${issues(parsed.error)}` };
        return installPackages(parsed.data);
      },
    });
  }
  const offerFix = sink.offerFix?.bind(sink);
  if (offerFix) {
    tools.push({
      name: 'offer_fix',
      description: 'In the chat after review: offer the operator a Send to fix button under your reply, with one line saying what to change. When the operator asked for a change, or when your reply recommends sending a change to Fix; never for a question alone.',
      schema: OfferFixSchema,
      async handler(input) {
        const parsed = OfferFixSchema.safeParse(input);
        if (!parsed.success) return { ok: false, text: `Invalid input, correct it and call offer_fix again:\n${issues(parsed.error)}` };
        return { ok: true, text: await offerFix(parsed.data.change, parsed.data.kind) };
      },
    });
  }
  const requestDomain = sink.requestDomain?.bind(sink);
  if (requestDomain) {
    tools.push({
      name: 'request_domain',
      description: 'Ask the operator to let your commands reach a site that is blocked: a failed download, package lookup or git clone, or a page the ticket links to. Blocks until they decide.',
      schema: RequestDomainSchema,
      async handler(input) {
        const parsed = RequestDomainSchema.safeParse(input);
        if (!parsed.success) return { ok: false, text: `Invalid input, correct it and call request_domain again:\n${issues(parsed.error)}` };
        const { host, why } = parsed.data;
        const decision = await requestDomain(host, why);
        if (decision === 'already') return { ok: true, text: `${host} is already allowed, so the failure has another cause: read the error again.` };
        if (decision === 'in_reply') return { ok: true, text: `Name ${host} and why you need it in your reply. The operator can allow it in Settings and ask you again.` };
        if (decision === 'refused') return { ok: true, text: `${host} is not allowed. Go on without it, and say in what you submit what you could not do because of it.` };
        return { ok: true, text: `${host} is allowed. The runner starts your session again so your commands can reach it: end your turn now, without running anything else.` };
      },
    });
  }
  const askBrowser = sink.askBrowser?.bind(sink);
  if (askBrowser) {
    tools.push({
      name: 'ask_browser',
      description: 'Ask the operator\'s Chrome to open a page and answer a question about it, or do something on it as a person would: a page that needs sign-in, an app that renders in the browser, '
        + 'how something looks, a form to fill in and submit. A separate session does what the question says and answers in a few sentences. Blocks until it answers, up to 10 minutes; at most 5 per phase.',
      schema: AskBrowserSchema,
      async handler(input) {
        const parsed = AskBrowserSchema.safeParse(input);
        if (!parsed.success) return { ok: false, text: `Invalid input, correct it and call ask_browser again:\n${issues(parsed.error)}` };
        return { ok: true, text: await askBrowser(parsed.data.url, parsed.data.question) };
      },
    });
  }
  if (proposeLesson) {
    tools.push({
      name: 'propose_lesson',
      description: 'Propose a lesson for every later job on this repository: one line, from the operator\'s answer or their send-back, only when it holds beyond this ticket. The operator keeps or drops it.',
      schema: ProposeLessonSchema,
      async handler(input) {
        const parsed = ProposeLessonSchema.safeParse(input);
        if (!parsed.success) return { ok: false, text: `Invalid input, correct it and call propose_lesson again:\n${issues(parsed.error)}` };
        const stored = await proposeLesson({ text: parsed.data.lesson, source: parsed.data.source, why: parsed.data.why });
        return { ok: true, text: stored ? 'Proposed. The operator decides whether later jobs get it; carry on with the phase.' : 'Already noted. Carry on with the phase.' };
      },
    });
  }
  return { tools, submitted };
}
