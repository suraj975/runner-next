/**
 * How a skill must be written to work inside a runner phase, and a check for instructions that only work in an
 * interactive session. Skills keep what the team wants done to the code; the runner owns everything around it.
 */
export const SKILL_AUTHORING_GUIDE = `A skill is a SKILL.md: front matter, then guidance the agent follows in a phase.

Front matter:
  name: lowercase letters, digits, - and _ (the same as the file's folder)
  description: one sentence on when and why it applies
  phases: [analysis, implementation, fix, review, discussion] (the ones it applies to)
  default: true to apply in those phases by default, false to apply only when a job or repo names it

What the runner already does, so a skill must not:
- It gives the agent the ticket (description, requirement fields, comments, attachments, parent). Do not fetch Jira,
  Confluence or Figma, and do not call MCP tools from the repository; they are not loaded.
- It sets up the worktree and the job's branch, runs the repo's checks, commits after verification and pushes after
  the push gate. Do not create worktrees or branches, commit, push or open a pull request.
- Each phase ends only through its submit tool: submit_plan (analysis), submit_implementation_report
  (implementation, fix), submit_review (review). Do not write the plan, spec, design or review to a file such as
  docs/plans/, docs/specs/ or docs/reviews/; put it in the submit call.
- Nobody chats with the agent during a phase. Do not ask questions one at a time, wait for the developer, or ask for
  approval of each section. Put open questions in the plan's decisions (2 to 4 options, a recommended one and why);
  the operator answers them at the plan gate. Use ask_operator only when continuing would be unsafe.
- All skills for a phase are already in the prompt. Do not tell the agent to invoke or load another skill.

What a skill should hold: what the team wants done to the code and how to judge it. Conventions, patterns, the
order to read things in, how to build and test, what a good criterion or finding looks like, which repository files
to read (for example .claude/knowledge/). Keep the reason when a rule is not obvious.`;

export type SkillConflictCode = 'commits' | 'branches' | 'waits_for_person' | 'writes_files' | 'outside_tools' | 'loads_skills';
export interface SkillConflict { code: SkillConflictCode; quote: string; fix: string }

const RULES: Array<{ code: SkillConflictCode; pattern: RegExp; fix: string }> = [
  {
    code: 'commits',
    pattern: /\bgit (commit|push)\b|(,|\band|\bthen)\s+commits\b|\bcommit (the|your|all|it|these|changes)\b|\bpush (the|your) (branch|changes)\b|\bopen (a )?(pull request|PR)\b/i,
    fix: 'Remove it: the runner commits after verification and pushes after the push gate.',
  },
  {
    code: 'branches',
    pattern: /\bgit (worktree|checkout -b|switch -c)\b|\b(set up|create|make) (a |an )?(new |dedicated |isolated )?(git )?(worktree|branch)\b|using-git-worktrees/i,
    fix: 'Remove it: the runner has already set up the worktree and the job\'s branch.',
  },
  {
    code: 'waits_for_person',
    pattern: /\bwait for (the |your )?(user|developer|human|partner|operator)\b|\bone question at a time\b|\bquestions? one at a time\b|\bone question per message\b|\bget (the )?user'?s? approval\b|\b(get|ask for) (the )?(user|developer)'s approval\b|\bask (the |your )?(user|developer|human partner)\b|\braise them with your human partner\b/i,
    fix: 'Put open questions in the plan\'s decisions; nobody answers mid-phase. Use ask_operator only when continuing is unsafe.',
  },
  {
    code: 'writes_files',
    pattern: /\b(save|saved|write|writes|written|create)\b[^.]{0,60}\bdocs\/(specs|plans|reviews)\b|\bdocs\/(specs|plans|reviews)\/\S*\.(md|ya?ml|txt)\b/i,
    fix: 'Submit it through the phase\'s tool (submit_plan, submit_review) instead of writing a file.',
  },
  {
    code: 'outside_tools',
    pattern: /\bAtlassian:|\bgetJiraIssue\b|\bgetConfluencePage\b|\b(fetch|read) the (jira|ticket|story|issue)( issue| story| page)?\b(?! (in|from) your prompt)|\b(Jira|Atlassian|Chrome DevTools|Figma|Confluence)( Dev Mode)? MCP\b|\bmcp__[a-z]/i,
    fix: 'Remove it: the ticket, its fields, comments and attachments are already in the prompt, and MCP servers from the repository are not loaded.',
  },
  {
    code: 'loads_skills',
    pattern: /REQUIRED SUB-SKILL|\bsuperpowers:[a-z]|\binvoke (the )?`?[a-z0-9-]+`? skill\b/i,
    fix: 'Remove it: every skill for the phase is already in the prompt; fold what is needed into this skill.',
  },
];

// A sentence that forbids the thing, or says the runner does it, is the guidance this check asks for.
const NEGATED = /\b(do not|don't|never|not|no|nor|without|instead of|cannot|can't|neither)\b|\bthe runner\b/i;

export function skillConflicts(markdown: string): SkillConflict[] {
  const sentences = markdown.split(/(?<=[.!?])\s+|\r?\n+/).map(s => s.trim()).filter(Boolean);
  const out: SkillConflict[] = [];
  for (const rule of RULES) {
    const hit = sentences.find(s => rule.pattern.test(s) && !NEGATED.test(s));
    if (hit) out.push({ code: rule.code, quote: hit.length > 160 ? `${hit.slice(0, 157)}…` : hit, fix: rule.fix });
  }
  return out;
}
