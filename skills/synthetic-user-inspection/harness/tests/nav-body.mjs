import { isNavError, retryNav } from '../lib.mjs';
export default async function test({ check }) {
  check('a page with no body yet is a navigation error', isNavError(new Error('page.evaluate: Error: navigation in progress: the new page has no body yet')));
  check('the old createTreeWalker failure on a null body is a navigation error', isNavError(new Error("page.evaluate: TypeError: Failed to execute 'createTreeWalker' on 'Document': parameter 1 is not of type 'Node'.")));
  let n = 0; const v = await retryNav({ waitForLoadState: async () => {}, waitForTimeout: async () => {}, isClosed: () => false }, async () => { if (++n < 3) throw new Error('navigation in progress: the new page has no body yet'); return 'ok'; });
  check('a snapshot that fails twice on a body-less page succeeds on the third try', v === 'ok' && n === 3);
}
