import { expect, type Page } from '@playwright/test';

/** URL search-param assertion — the shells persist list/tab/wizard state
 * in the URL (`useListShellState`, `useDetailShellTab`,
 * `useWizardShellStep`), so specs assert state through the URL, not
 * internals. */
export async function expectUrlParam(page: Page, key: string, value: string): Promise<void> {
  await expect(page).toHaveURL((url) => url.searchParams.get(key) === value);
}

/** No horizontal page scroll — the 320/640 px reflow criterion (used by
 * the [8.5.6] responsive suite; lives here because it is a generic
 * page-level assertion, not a suite-specific one). */
export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const { overflow, wide } = await page.evaluate(() => {
    const el = document.documentElement;
    const overflow = el.scrollWidth - el.clientWidth;
    // On failure, name the elements whose right edge passes the viewport.
    const wide: string[] = [];
    if (overflow > 1) {
      for (const node of document.body.querySelectorAll('*')) {
        if (node.getBoundingClientRect().right <= el.clientWidth + 1) continue;
        // Content a fitting ancestor clips (truncate, overflow-hidden) cannot scroll the page.
        let clipped = false;
        for (let p = node.parentElement; p && p !== document.body; p = p.parentElement) {
          if (
            getComputedStyle(p).overflowX !== 'visible' &&
            p.getBoundingClientRect().right <= el.clientWidth + 1
          ) {
            clipped = true;
            break;
          }
        }
        if (clipped) continue;
        // The outermost one: its parent still fits, so it names the component that overflows.
        const parent = node.parentElement;
        if (
          parent &&
          parent !== document.body &&
          parent.getBoundingClientRect().right > el.clientWidth + 1
        ) {
          continue;
        }
        const classes = [...node.classList].slice(0, 4).join('.');
        const label =
          node.getAttribute('aria-label') ?? node.textContent?.trim().slice(0, 30) ?? '';
        wide.push(`${node.tagName.toLowerCase()}${classes ? `.${classes}` : ''} "${label}"`);
        if (wide.length >= 5) break;
      }
    }
    return { overflow, wide };
  });
  // +1 absorbs subpixel rounding (WCAG 1.4.10 reflow check, [8.5.6]).
  expect(
    overflow,
    `document should not scroll horizontally (past the edge: ${wide.join(', ')})`,
  ).toBeLessThanOrEqual(1);
}

/** [8.14.7] `expectNoHorizontalScroll` only measures `document.
 * documentElement` — before `DataTable`'s card mode existed, that was the
 * whole story, since the table's own `overflow-x-auto` region (`data-
 * table.tsx`) was the *intended* place for a 320px phone to scroll. That
 * inner scroll is exactly the defect [8.14.7] fixes: on a phone the
 * table's own scroll region should never need to scroll once card mode
 * has replaced it. This walks every element in the page (not just
 * `DataTable`'s known region) so a failure names the actual offending
 * selector rather than asserting a single hardcoded one — any *other*
 * `overflow-x: auto/scroll` element wider than its box is just as much a
 * phone-usability defect as the table was. */
export async function expectNoInnerHorizontalScroll(page: Page): Promise<void> {
  const offenders = await page.evaluate(() => {
    function cssSelector(element: Element): string {
      if (element.id) return `#${element.id}`;
      const classes = Array.from(element.classList).slice(0, 2).join('.');
      const tag = element.tagName.toLowerCase();
      return classes ? `${tag}.${classes}` : tag;
    }

    // Dev-only debugging chrome (`__root.tsx`'s `import.meta.env.DEV &&
    // <TanStackRouterDevtools />` / `<ReactQueryDevtools />`) is never
    // shipped to a real user, but this walk is otherwise indiscriminate —
    // exclude it by its stable, library-owned class names rather than
    // scoping the whole check to app content some other way.
    const DEVTOOLS_SELECTOR = '.TanStackRouterDevtools, .tsqd-parent-container';

    const found: string[] = [];
    for (const element of document.querySelectorAll('*')) {
      if (element.closest(DEVTOOLS_SELECTOR)) continue;
      const overflowX = window.getComputedStyle(element).overflowX;
      if (overflowX !== 'auto' && overflowX !== 'scroll') continue;
      // +1 absorbs subpixel rounding, same tolerance as the document-level check.
      if (element.scrollWidth - element.clientWidth > 1) {
        found.push(cssSelector(element));
      }
    }
    return found;
  });
  expect(offenders, `elements with inner horizontal scroll: ${offenders.join(', ')}`).toEqual([]);
}
