// Clears cookie banners, consent dialogs and pop-ups (promotions, newsletter and sign-in prompts) before a screen is looked at.
// Consent: reject or "necessary only" first, accept only if there is no reject. Other pop-ups: close, dismiss, "not now".
// It never fills anything in and never touches a human check. Everything it clicks is returned so reports can say so.

// Runs inside a frame. Finds the best dismiss control in an overlay, marks it, and says what it is.
function findDismiss(overlayFrame) {
  const vw = innerWidth, vh = innerHeight;
  const visible = el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0'; };
  const REJECT = /^(reject( all| non-?essential)?( cookies)?|decline( all)?|deny( all)?|refuse( all)?|only (strictly )?(necessary|essential)( cookies)?|(use )?(strictly )?necessary( cookies)? only|essential( cookies)? only|continue without accepting|disagree|do not (accept|consent)|disable all|object to all)\b/i;
  const ACCEPT = /^(accept( all( cookies)?| and close| & close)?|allow( all( cookies)?)?|agree( and continue)?|i (agree|accept|understand)|got it|ok(ay)?|understood|consent|confirm( my)? (choices|selection|preferences)|save( and| &)? (exit|close|continue)|save (preferences|settings|choices))$/i;
  const CLOSE = /^(×|✕|✖|x|close( this)?( window| dialog| popup| pop-up| banner)?|dismiss|not now|maybe later|no,? thanks|no thank you|skip( for now)?|continue without( an account| signing in| logging in| registering)?|stay (signed|logged) out|remain (signed|logged) out|remind me later|later|i'?ll do it later)$/i;
  const CONSENT = /cookie|consent|privacy|gdpr|ccpa|tracking|partners|personali[sz]ed ads|your choices/i;
  const overlayOf = el => {
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a), r = a.getBoundingClientRect(), area = r.width * r.height / (vw * vh), role = a.getAttribute('role');
      if (role === 'dialog' || role === 'alertdialog' || a.getAttribute('aria-modal') === 'true') return a;
      if ((cs.position === 'fixed' || cs.position === 'sticky') && (area >= 0.04 || (r.width >= vw * 0.6 && r.height >= 40))) return a;
      if (/(^|[\s_-])(cookie|consent|gdpr|modal|popup|pop-up|overlay|newsletter|interstitial|banner)([\s_-]|$)/i.test((a.id || '') + ' ' + (typeof a.className === 'string' ? a.className : '')) && area >= 0.02) return a;
    }
    return null;
  };
  const found = [];
  for (const b of [...document.querySelectorAll('button,[role=button],a,input[type=button],input[type=submit]')].filter(visible)) {
    const label = (b.getAttribute('aria-label') || b.innerText || b.value || b.title || '').trim().replace(/\s+/g, ' ');
    const r0 = b.getBoundingClientRect(), top = document.elementFromPoint(r0.x + r0.width / 2, r0.y + r0.height / 2);
    const inWindow = r0.top >= 0 && r0.left >= 0 && r0.bottom <= vh && r0.right <= vw;   // out of the window: the click scrolls it into view, so skip the test
    if (inWindow && !(top && (top === b || b.contains(top) || top.contains(b)))) continue;   // covered by another overlay: handle the top one first
    const box = overlayFrame ? document.body : overlayOf(b); if (!box) continue;
    const consent = CONSENT.test((box.innerText || '').slice(0, 1500));
    let kind = null, rank = 99;
    if (consent && REJECT.test(label)) { kind = 'cookie or consent banner'; rank = 1; }
    else if (consent && ACCEPT.test(label)) { kind = 'cookie or consent banner'; rank = 2; }
    else if (CLOSE.test(label)) { kind = consent ? 'cookie or consent banner' : 'pop-up'; rank = 3; }
    else if (!label) { const r = b.getBoundingClientRect(); if (r.width <= 56 && r.height <= 56 && /close|dismiss/i.test((b.getAttribute('aria-label') || '') + (b.title || '') + (typeof b.className === 'string' ? b.className : '') + (b.id || ''))) { kind = 'pop-up'; rank = 3; } }
    if (kind) found.push({ b, label: label || '(close icon)', kind, rank });
  }
  found.sort((a, b) => a.rank - b.rank);
  const f = found[0]; if (!f) return null;
  f.b.setAttribute('data-sw-dismiss', '1');
  return { kind: f.kind, label: f.label };
}

const CMP = /consent|cookie|privacy|cmp|gdpr|onetrust|trustarc|didomi|sourcepoint|usercentrics|cookiebot|quantcast|popup|modal/i;

export async function dismissOverlays(page, { max = 4 } = {}) {
  const done = [], vp = page.viewportSize() || { width: 1366, height: 640 };
  for (let i = 0; i < max; i++) {
    let hit = null, where = null;
    for (const fr of page.frames()) {
      let overlayFrame = false;
      if (fr !== page.mainFrame()) {
        try {
          const el = await fr.frameElement(), box = await el.boundingBox();
          if (!box || box.width < 40 || box.height < 30) continue;
          const info = await el.evaluate(e => ({ pos: getComputedStyle(e).position, meta: `${e.id} ${e.className} ${e.name || ''} ${e.src || ''}` }));
          overlayFrame = (box.width * box.height >= 0.2 * vp.width * vp.height && /fixed|absolute/.test(info.pos)) || CMP.test(info.meta);
        } catch { continue; }
      }
      try { hit = await fr.evaluate(findDismiss, overlayFrame); } catch { hit = null; }
      if (hit) { where = fr; break; }
    }
    if (!hit) break;
    try { await where.locator('[data-sw-dismiss="1"]').first().click({ timeout: 3000 }); done.push(hit); }
    catch { await where.evaluate(() => document.querySelector('[data-sw-dismiss="1"]')?.removeAttribute('data-sw-dismiss')).catch(() => {}); break; }
    await page.waitForTimeout(700);
  }
  return done;
}
