/**
 * Sets the value of an input element via page.evaluate.
 * Supports comma-separated selectors — tries each one until found.
 * Works with React/Vue controlled inputs by dispatching events.
 * @param {import('playwright-core').Page} page
 * @param {string} selector - Single selector or comma-separated list
 * @param {string} value
 */
export async function setInputValue(page, selector, value) {
  const selectors = selector.split(',').map(s => s.trim());
  for (const sel of selectors) {
    const found = await page.evaluate(({ s, val }) => {
      try {
        const el = document.querySelector(s);
        if (el) {
          el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }
      } catch {}
      return false;
    }, { s: sel, val: value });
    if (found) return;
  }
  throw new Error(`No input found for any selector: ${selector}`);
}

/**
 * Clicks an element via page.evaluate.
 * Supports comma-separated selectors — tries each one until found.
 * @param {import('playwright-core').Page} page
 * @param {string} selector - Single selector or comma-separated list
 */
export async function clickElement(page, selector) {
  const selectors = selector.split(',').map(s => s.trim());
  for (const sel of selectors) {
    const found = await page.evaluate((s) => {
      try {
        const el = document.querySelector(s);
        if (el) { el.click(); return true; }
      } catch {}
      return false;
    }, sel);
    if (found) return;
  }
  throw new Error(`No element found for any selector: ${selector}`);
}
