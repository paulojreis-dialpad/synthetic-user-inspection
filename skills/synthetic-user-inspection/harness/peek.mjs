// What a first-time viewer sees at one URL: visible text and named controls. For the scan step and for building persona term lists.
// node peek.mjs URL [--size small-laptop]
import { sizeList, openContext, pageSnapshot, settle } from './lib.mjs';
const url = process.argv[2]; const i = process.argv.indexOf('--size'); const size = sizeList(i > -1 ? process.argv[i + 1] : 'small-laptop')[0];
const { browser, context } = await openContext(size); const page = await context.newPage();
await page.goto(url, { waitUntil: 'load', timeout: 30000 }); await settle(page, { first: true });
const s = await page.evaluate(pageSnapshot);
console.log(JSON.stringify({ url, title: await page.title(), controls: s.items.map(x => ({ kind: x.role || x.tag, name: x.name || x.placeholder })), text: s.text }, null, 1));
await browser.close();
