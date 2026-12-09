import type { BrowserContext, Page } from '@playwright/test';

import {
  activateInvite,
  patch,
  post,
  provisionSchool,
  resendSchoolAdminInvitation,
  platformApiSession,
} from '../api';
import { shells } from '../config';
import { expect, test } from '../fixtures/test';
import { t } from '../i18n';
import { focusedText, selectByTypeahead, tabUntilFocused } from './keyboard-utils';

/**
 * [33.5.1] Shift/version/group, KEYBOARD ONLY: use a shift from Routines setup,
 * create a class using it, then filter the class list by it. No
 * `page.mouse` and no `.click(` call anywhere in this file.
 *
 * Runs against a *dedicated* tenant provisioned over the API
 * (`provisionSchool`/`activateInvite`, same pattern as
 * `journeys/backup-restore.spec.ts`), not the shared seeded one: [D5] hides
 * the class form's shift field until the tenant has 2+ shifts configured,
 * so this journey has to add two — and `playwright.config.ts`'s
 * `fullyParallel: true` means writing two shifts onto the shared
 * `default-school` tenant could race another worker's spec reading that
 * tenant's vocabulary mid-run. `api.ts`'s own `markableDateIso` comment
 * steers specs away from touching shared tenant settings for the same
 * reason; a dedicated tenant sidesteps it entirely instead of adding
 * cleanup this file would still have to get right under parallelism.
 */
test.describe('organisation structure', () => {
  test.setTimeout(60_000);

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  const schoolName = `E2E Org School ${suffix}`;
  const schoolSlug = `e2e-org-school-${suffix}`;
  const adminEmail = `org-admin-${suffix}@e2e.example.com`;
  const shiftOne = `Prabhati ${suffix}`;
  const shiftTwo = `Dibashi ${suffix}`;
  const className = `E2E Kbd Class ${suffix}`.slice(0, 50);
  const yearName = `E2E Kbd Year ${suffix}`;

  let adminContext: BrowserContext;
  let adminPage: Page;

  test.beforeAll(async ({ browser, playwright }) => {
    const setupRequest = await playwright.request.newContext({ baseURL: shells.app.baseURL });
    try {
      const superAdmin = await platformApiSession(setupRequest);
      const provisioned = await provisionSchool(
        setupRequest,
        superAdmin,
        schoolName,
        schoolSlug,
        'Org Admin',
        adminEmail,
      );
      const inviteToken = await resendSchoolAdminInvitation(
        setupRequest,
        superAdmin,
        provisioned.schoolId,
        provisioned.adminUserId,
      );
      const activated = await activateInvite(setupRequest, inviteToken, 'A-strong-org-pw-1');
      const adminSession = { token: activated.token, tenantId: activated.tenantId };
      // [13.5.1] A fresh school's admin is sent from /dashboard to the setup
      // wizard once; this journey starts on the dashboard, so mark it seen.
      await patch(setupRequest, adminSession, '/onboarding', { seen: true });

      // The class form needs an academic year to attach to (`academicYearId`
      // is a required field) — creating one is bookkeeping, not the feature
      // this journey proves, so it's seeded over the API like every other
      // keyboard spec seeds its scaffolding (`createStudentsInSection`,
      // `createTeacherForSection`).
      await post(setupRequest, adminSession, '/academic-years', {
        name: yearName,
        start_date: '2026-01-01',
        end_date: '2026-12-31',
      });

      // Shifts are added in Routines setup (not Settings); seed two over the API so the
      // class form shows its shift field (D5 hides it under two).
      for (const [i, name] of [shiftOne, shiftTwo].entries()) {
        await post(setupRequest, adminSession, '/routines/shifts', {
          name,
          day_starts_at: '08:00',
          day_ends_at: '16:00',
          sequence: i + 1,
        });
      }

      const state = await setupRequest.storageState();
      adminContext = await browser.newContext({
        storageState: {
          ...state,
          origins: [
            {
              origin: shells.app.baseURL.replace(/\/$/, ''),
              localStorage: [
                {
                  name: 'biddaloy:activeTenant',
                  value: JSON.stringify({
                    tenantId: activated.tenantId,
                    role: activated.role,
                  }),
                },
                // [30.1.3]: both nav groups this journey needs start
                // collapsed unless they own the active route — same
                // pre-seed `journeys/keyboard/attendance.spec.ts` uses for
                // its own group, so the journey never spends a Tab/Enter
                // pair expanding a group instead of reaching a link.
                { name: 'nav-group-collapsed-v2:administration', value: 'false' },
                { name: 'nav-group-collapsed-v2:academics', value: 'false' },
              ],
            },
          ],
        },
      });
    } finally {
      await setupRequest.dispose();
    }
    adminPage = await adminContext.newPage();
  });

  test.afterAll(async () => {
    await adminContext.close();
  });

  test('add a shift, create a class with it, then filter by it — no mouse', async () => {
    const page = adminPage;

    await test.step('skip link first', async () => {
      await page.goto('/dashboard');
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await page.evaluate(() => {
        document.body.setAttribute('tabindex', '-1');
        document.body.focus();
        document.body.removeAttribute('tabindex');
      });
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: t('nav.skipToContent') })).toBeFocused();
    });

    await test.step('keyboard-navigate to Classes', async () => {
      await page.evaluate(() => {
        document.body.setAttribute('tabindex', '-1');
        document.body.focus();
        document.body.removeAttribute('tabindex');
      });
      await page.keyboard.press('Tab');
      // [30.1.3] The classes nav item's label is the plural entity noun
      // (`useEntityLabel('class', { count: 2 })`), not `nav.items.classes`
      // — that key exists but this item doesn't use it.
      await tabUntilFocused(page, t('common.entities.class_other'), 150, { tag: 'a' });
      await page.keyboard.press('Enter');
      // Same late `useRouteFocus` <h1> focus — if it lands after the dialog
      // opens, Radix's trap re-focuses the name input with select: true and
      // the next keystroke wipes what was typed.
      await expect(
        page.getByRole('heading', { name: t('classes.list.title'), exact: true }),
      ).toBeFocused();
    });

    await test.step('create a class with the first shift, without touching the mouse', async () => {
      await tabUntilFocused(page, t('classes.list.addClass'), 150, { tag: 'BUTTON' });
      await page.keyboard.press('Enter');
      await expect(
        page.getByRole('heading', { name: t('classes.classForm.createTitle') }),
      ).toBeVisible();

      // Radix focuses (and selects) the first field on open; typing before that
      // lands lets the late select() swallow the first keystroke.
      const nameInput = page.getByLabel(t('classes.classForm.nameLabel'));
      await expect(nameInput).toBeFocused();
      await page.keyboard.type(className);
      await expect(nameInput).toHaveValue(className);

      await tabUntilFocused(page, t('classes.classForm.academicYearLabel'), 20, {
        tag: 'BUTTON',
      });
      await selectByTypeahead(page, yearName);

      await tabUntilFocused(page, t('classes.classForm.shiftLabel'), 20, { tag: 'BUTTON' });
      await selectByTypeahead(page, shiftOne);

      await tabUntilFocused(page, t('classes.classForm.save'), 20, { tag: 'BUTTON' });
      await page.keyboard.press('Enter');

      await expect(page.getByRole('link', { name: className })).toBeVisible();
    });

    await test.step('filter the class list by that shift', async () => {
      await page.evaluate(() => {
        document.body.setAttribute('tabindex', '-1');
        document.body.focus();
        document.body.removeAttribute('tabindex');
      });
      await page.keyboard.press('Tab');
      await tabUntilFocused(page, t('classes.list.shiftLabel'), 150, { tag: 'BUTTON' });
      await selectByTypeahead(page, shiftOne);

      await expect(page.getByRole('link', { name: className })).toBeVisible();
    });
  });
});
