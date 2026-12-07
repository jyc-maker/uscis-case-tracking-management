'use strict';

/**
 * Runs INSIDE the browser page (passed to page.evaluate / waitForFunction).
 * Must be self-contained: no closures over Node variables.
 *
 * Reads the Case Status Online result area without relying on generated
 * class names or ids:
 *  - result: the smallest element whose text contains "Receipt Number" and the
 *    receipt being looked up; the status title is the element right above it
 *    (or the nearest heading before it).
 *  - error: the smallest element whose text starts with "Error:".
 *  - blocked: a CAPTCHA / bot check / access-denied page.
 * Returns { kind: 'result'|'error'|'blocked'|'none', title, detail, message, challenge }.
 */
function extractStatus(receipt) {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const body = document.body;
  if (!body) return { kind: 'none' };
  const bodyText = norm(body.innerText || body.textContent);
  const pageTitle = norm(document.title);

  const visible = (el) => {
    const st = window.getComputedStyle(el);
    return st.display !== 'none' && st.visibility !== 'hidden';
  };
  const textOf = (el) => norm(el.innerText || el.textContent);
  const smallest = (els) => els.sort((a, b) => textOf(a).length - textOf(b).length)[0];
  const all = Array.from(body.querySelectorAll('p, div, span, li, section, article'))
    .filter((el) => !el.closest('input, textarea, select, script, style, noscript'))
    .filter(visible);

  // 1. Result paragraph mentioning this receipt number.
  const rn = (receipt || '').toUpperCase();
  const stripped = (s) => s.toUpperCase().replace(/[\s-]/g, '');
  const candidates = all.filter((el) => {
    const t = textOf(el);
    return /Receipt Number/i.test(t) && rn && stripped(t).includes(rn);
  });
  const detailEl = smallest(candidates);
  if (detailEl) {
    let title = null;
    // Prefer the element directly above the paragraph (heading + paragraph pattern).
    let node = detailEl;
    for (let depth = 0; depth < 4 && node && !title; depth++) {
      let sib = node.previousElementSibling;
      while (sib && !norm(sib.textContent)) sib = sib.previousElementSibling;
      if (sib) {
        const t = textOf(sib);
        if (t && t.length <= 200 && !/receipt number/i.test(t)) title = t;
        break;
      }
      node = node.parentElement;
    }
    // Fallback: nearest heading before the paragraph in document order.
    if (!title) {
      const heads = Array.from(body.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')).filter(
        (h) => h.compareDocumentPosition(detailEl) & Node.DOCUMENT_POSITION_FOLLOWING && textOf(h)
      );
      if (heads.length) title = textOf(heads[heads.length - 1]);
    }
    return { kind: 'result', title, detail: textOf(detailEl) };
  }

  // 2. Error message from the page, e.g. "Error: Please enter an application receipt number."
  const errEls = all.filter((el) => /^Error\b\s*:/i.test(textOf(el)));
  const errEl = smallest(errEls);
  if (errEl) return { kind: 'error', message: textOf(errEl) };

  // 3. Blocked / bot check. We never try to get past these.
  const captchaFrame = body.querySelector(
    'iframe[src*="captcha" i], iframe[title*="captcha" i], iframe[src*="challenges.cloudflare.com"], ' +
      'input[name="cf-turnstile-response"], .cf-turnstile, .g-recaptcha, .h-captcha, #challenge-form'
  );
  const blockedRe = /captcha|performing security verification|verif(?:y|ies) you are not a bot|just a moment\.\.\.|verify (?:that )?you are (?:a )?human|are you a robot|access denied|request unsuccessful|unusual traffic|too many requests|request blocked/i;
  const titleSaysCheck = /^just a moment|attention required|access denied/i.test(pageTitle);
  if (captchaFrame || titleSaysCheck || (blockedRe.test(bodyText) && bodyText.length < 3000)) {
    // challenge: a check a person can complete (CAPTCHA, "Verify you are human").
    // Otherwise it's a refusal (access denied, too many requests).
    const challenge = !!captchaFrame || /^just a moment/i.test(pageTitle) || /captcha|security verification|not a bot|verify (?:that )?you are (?:a )?human|are you a robot|just a moment/i.test(bodyText);
    return { kind: 'blocked', challenge, message: (bodyText || pageTitle).slice(0, 300) };
  }

  return { kind: 'none' };
}

module.exports = { extractStatus };
