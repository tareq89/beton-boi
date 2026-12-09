import { cleanupTestState, renderWithRouter, userEvent } from '@biddaloy/ui/test';
import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { routeTree } from '../../../routeTree.gen';

/** `/staff/new` — add-staff on its own page; the setup wizard links here with `?from=welcome`. */
describe('/staff/new', () => {
  afterEach(cleanupTestState);

  function open(entry: string, role: 'ADMIN' | 'TEACHER' = 'ADMIN') {
    return renderWithRouter(routeTree, {
      initialEntries: [entry],
      tenantId: 'tenant-1',
      role,
      locale: 'en',
    });
  }

  it('renders the add-staff form as a full page', async () => {
    open('/staff/new');
    expect(await screen.findByRole('heading', { name: 'Add staff member' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });

  it('Cancel goes back to the staff list', async () => {
    const { router } = open('/staff/new');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/staff'));
  });

  it('Cancel goes back to the wizard when opened from it', async () => {
    const { router } = open('/staff/new?from=welcome');
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/welcome'));
  });

  // Needs USER_CREATE (route-permissions.ts); a teacher does not have it.
  it('is not reachable by a teacher', async () => {
    open('/staff/new', 'TEACHER');
    expect(await screen.findByText('Back to dashboard')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Add staff member' })).toBeNull();
  });
});
