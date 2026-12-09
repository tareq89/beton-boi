import { expect, type Page } from '@playwright/test';

import { t } from '../i18n';

/** `/welcome` (`client-admin/src/features/onboarding`): doors, a setup path, people, done. */
export class WelcomePage {
  constructor(readonly page: Page) {}

  async expectLoaded(): Promise<void> {
    await expect(this.page).toHaveURL(/\/welcome/);
    // The welcome chunk compiles on first hit; the 5s default loses that race.
    await expect(
      this.page.getByRole('heading', { name: t('onboardingSetup.doors.heading') }),
    ).toBeVisible({ timeout: 30_000 });
  }

  door(key: 'guided' | 'excel' | 'later') {
    return this.page.getByRole('radio', { name: t(`onboardingSetup.doors.${key}.title`) });
  }

  button(key: string) {
    return this.page.getByRole('button', { name: t(`onboardingSetup.${key}`) });
  }

  /** Guided setup, curriculum step: ticks a suggested shift ("Morning" or "Day") and saves it. */
  async addShift(name: 'Morning' | 'Day'): Promise<void> {
    await this.page.getByRole('checkbox', { name, exact: true }).click();
    await this.button('guided.shifts.save').click();
    // Saved shifts show as ticked, disabled rows; Save goes off with nothing left to add.
    await expect(this.page.getByRole('checkbox', { name, exact: true })).toBeDisabled();
  }

  async next(): Promise<void> {
    await this.button('footer.next').click();
  }
}
