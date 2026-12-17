// A scroll claim counts only the runs that scrolled; the end page issue names the summary box the persona used.
import { pathToFileURL } from 'node:url';
export default async function ({ check, here, path }) {
  const is = await import(pathToFileURL(path.join(here, 'issues.mjs')).href);
  const st = (step, action, text) => ({ step, action, url: '/p', result: `${action}`, intention: text, probe: { looking_for: text, expects: text, confusion: 'slight', confidence: 3 } });
  const run = (id, steps) => ({ id, pid: id.split('__')[0], size: 'laptop', steps, finalUrl: 'https://x.test/p' });
  const runs = [
    run('a__laptop__r1', [st(1, 'click', 'the article is below the fold of the results'), st(2, 'scroll_down', 'scroll to see the article below the fold')]),
    run('b__laptop__r1', [st(1, 'click', 'the article is below the fold of the results'), st(2, 'click', 'open the article below the fold')]),
    run('c__laptop__r1', [st(1, 'click', 'the article is below the fold of the results')]),
  ];
  const issue = { title: 'The article sat below the fold and needed a scroll', what: 'Personas scrolled to reach it.', evidence_terms: ['below the fold', 'the article'], evidence_kind: 'seen', evidenceCandidates: [], foundBy: ['walkthrough'] };
  const info = is.applyEvidence(issue, { runs, outcome: null });
  check('scroll claim: only the run that scrolled is counted (not the 2 that only said "below the fold")', issue.counts.runs === 1 && issue.evidence_runs.join() === 'a__laptop__r1');
  check('scroll claim: the others are named in the alternative explanations', (issue.alternative_explanations || []).some(a => /Only 1 of 3 runs/.test(a)));
  const cc = is.countCheck(issue, { runs });
  check('scroll claim: the independent count is the runs with a scroll action', cc.independent === 1 && cc.ok === true);
  const plain = { title: 'The article sat below the fold', what: 'It was low on the page.', evidence_terms: ['below the fold', 'the article'], evidence_kind: 'seen', evidenceCandidates: [], foundBy: ['walkthrough'] };
  is.applyEvidence(plain, { runs, outcome: null });
  check('no scroll claim: runs that mention it are counted as before', plain.counts.runs === 3);
}
