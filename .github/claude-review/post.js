// Posts Claude's review. Claude itself has no access to GitHub: it returned a verdict, and this
// decides, with rules nobody can talk it out of, whether that verdict may count as an approval.
/* eslint-disable no-console */
const NEEDS_A_PERSON = [
  { test: /^\.github\//, why: 'workflows' },
  { test: /^\.claude\/|(^|\/)CLAUDE\.md$/, why: 'instructions for AI tools' },
  { test: /^test\/ci\//, why: 'the checks themselves' },
  { test: /^(packaging\/|build-windows\.ps1|notarize\.js|entitlements)/, why: 'packaging' },
  { test: /(^|\/)(package(-lock)?\.json|\.npmrc)$/, why: 'packages and scripts' },
];
const SECRET =
  /sk-ant-|hf_[A-Za-z0-9]{20}|gh[pousr]_[A-Za-z0-9]{20}|github_pat_|sig=[A-Za-z0-9%]{20}/;

function decide({ review, checksPassed, files, authorCanWrite, fromFork }) {
  const reasons = [];
  const blocking = review.findings.filter((f) => f.blocking);
  if (blocking.length) reasons.push(`${blocking.length} blocking finding(s)`);
  if (review.verdict !== 'approve' && !blocking.length) reasons.push('Claude asks for a person');
  if (!checksPassed) reasons.push('the Continuous Deployment tests did not pass');
  // the recordings may not leave the foundation, so a fork's accuracy cannot be measured
  if (fromFork) reasons.push('it comes from a fork, so accuracy was not measured');
  if (!authorCanWrite) reasons.push('the author is not a member of this repository');
  if (!files.length) reasons.push('the list of changed files could not be read');
  NEEDS_A_PERSON.forEach(({ test, why }) => {
    if (files.some((f) => test.test(f))) reasons.push(`it changes ${why}`);
  });
  return { approve: reasons.length === 0, reasons };
}

function body({ review, decision, sha }) {
  const list = review.findings.map(
    (f) => `- ${f.blocking ? '**Blocking** ' : ''}\`${f.file}:${f.line}\` ${f.problem}`,
  );
  const text = [
    decision.approve
      ? '**Claude: approved.**'
      : `**Claude: a person has to approve this one** (${decision.reasons.join('; ')}).`,
    '',
    review.summary,
    '',
    ...(list.length ? list : ['Nothing found.']),
    '',
    `<sub>Automatic review of ${sha.slice(0, 8)}. Claude never merges.</sub>`,
  ].join('\n');
  if (SECRET.test(text)) throw new Error('the review looks like it holds a secret; not posted');
  // no @mention from a review can notify anybody
  return text.replace(/@(?=\w)/g, '@\u200b');
}

module.exports = async ({ github, context, core, review, pr, sha, checksPassed }) => {
  const { owner, repo } = context.repo;
  const at = { owner, repo, pull_number: pr };
  const { data: now } = await github.rest.pulls.get(at);
  if (now.head.sha !== sha || now.state !== 'open') {
    core.notice('The pull request has moved on since this review; nothing posted.');
    return;
  }
  const changed = await github.paginate(github.rest.pulls.listFiles, { ...at, per_page: 100 });
  // a renamed file counts under both names
  const files = changed.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  const { data: access } = await github.rest.repos.getCollaboratorPermissionLevel({
    owner,
    repo,
    username: now.user.login,
  });
  const authorCanWrite = ['admin', 'write'].includes(access.permission);
  const fromFork = !now.head.repo || now.head.repo.full_name !== `${owner}/${repo}`;
  const complete = changed.length === now.changed_files;
  const decision = decide({
    review,
    checksPassed,
    files: complete ? files : [],
    authorCanWrite,
    fromFork,
  });
  const post = (event, d) =>
    github.rest.pulls.createReview({
      ...at,
      commit_id: sha,
      event,
      body: body({ review, decision: d, sha }),
    });
  if (!decision.approve) {
    await post('COMMENT', decision);
    return;
  }
  try {
    await post('APPROVE', decision);
  } catch (e) {
    // Settings > Actions > General > "Allow GitHub Actions to create and approve pull requests" is off
    core.warning(`Could not approve: ${e.message}`);
    await post('COMMENT', {
      approve: false,
      reasons: ['Claude would approve, but this repository does not let Actions approve'],
    });
  }
};
module.exports.decide = decide;
module.exports.body = body;
