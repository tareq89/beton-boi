import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { cleanupTestState, renderWithProviders } from '../test/render-with-providers';

import { ChangePasswordForm } from './change-password-form';

afterEach(async () => {
  await cleanupTestState();
});

describe('ChangePasswordForm', () => {
  it('[31.2.14a] titles the card with an h2 and a right-aligned auto-width submit', async () => {
    renderWithProviders(<ChangePasswordForm onSubmit={vi.fn()} />, { locale: 'en' });
    expect(
      (await screen.findByRole('heading', { level: 2, name: 'Change password' })).tagName,
    ).toBe('H2');
    expect(screen.getByRole('button', { name: 'Change password' }).className).toContain(
      'md:w-auto',
    );
  });

  it('gives each show-password toggle a distinct name', async () => {
    renderWithProviders(<ChangePasswordForm onSubmit={vi.fn()} />, { locale: 'en' });
    await screen.findByLabelText('Current password');
    for (const field of ['Current password', 'New password', 'Confirm new password']) {
      expect(screen.getByRole('button', { name: `Show password: ${field}` })).toBeTruthy();
    }
  });

  it('submits { current_password, new_password } only — never the confirm field', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<ChangePasswordForm onSubmit={onSubmit} />, { locale: 'en' });

    await user.type(await screen.findByLabelText('Current password'), 'old-pass');
    await user.type(screen.getByLabelText('New password'), 'New-pass1!');
    await user.type(screen.getByLabelText('Confirm new password'), 'New-pass1!');
    await user.click(screen.getByRole('button', { name: 'Change password' }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        current_password: 'old-pass',
        new_password: 'New-pass1!',
      }),
    );
  });

  it('blocks submit when the confirm field does not match', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<ChangePasswordForm onSubmit={onSubmit} />, { locale: 'en' });

    await user.type(await screen.findByLabelText('Current password'), 'old-pass');
    await user.type(screen.getByLabelText('New password'), 'New-pass1!');
    await user.type(screen.getByLabelText('Confirm new password'), 'different');
    await user.click(screen.getByRole('button', { name: 'Change password' }));

    expect(await screen.findByText('Passwords do not match')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('reports match / mismatch live, in a polite region, as the confirm field changes', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ChangePasswordForm onSubmit={vi.fn()} />, { locale: 'en' });

    await user.type(await screen.findByLabelText('New password'), 'New-pass1!');
    await user.type(screen.getByLabelText('Confirm new password'), 'New-pass');
    const status = screen.getByText('Passwords do not match.').closest('[aria-live]');
    expect(status?.getAttribute('aria-live')).toBe('polite');

    await user.type(screen.getByLabelText('Confirm new password'), '1!');
    expect(status?.textContent).toBe('Passwords match');
  });

  it('shows required-field errors on an empty submit, and does not invent a strength policy', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<ChangePasswordForm onSubmit={onSubmit} />, { locale: 'en' });

    await user.click(await screen.findByRole('button', { name: 'Change password' }));

    await waitFor(() => {
      expect(screen.getByText('Enter your current password')).toBeTruthy();
      expect(screen.getByText('Enter a new password')).toBeTruthy();
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('shows the live rules under the new password and blocks a weak one', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    renderWithProviders(<ChangePasswordForm onSubmit={onSubmit} />, { locale: 'en' });

    await user.type(await screen.findByLabelText('Current password'), 'old-pass');
    await user.type(screen.getByLabelText('New password'), 'weak');
    expect(screen.getByText('At least 8 characters')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    await user.type(screen.getByLabelText('Confirm new password'), 'weak');
    await user.click(screen.getByRole('button', { name: 'Change password' }));

    await waitFor(() => expect(screen.getAllByText('At least 8 characters').length).toBe(2));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('shows the too-long line for the submitted password only (#2469)', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(<ChangePasswordForm onSubmit={onSubmit} />, {
      locale: 'en',
    });
    const tooLong = 'Use a shorter password — at most 72 letters, or 24 Bangla letters.';

    await user.type(await screen.findByLabelText('Current password'), 'old-pass');
    await user.type(screen.getByLabelText('New password'), 'New-pass1!');
    await user.type(screen.getByLabelText('Confirm new password'), 'New-pass1!');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    // The server answered PASSWORD_TOO_LONG.
    rerender(<ChangePasswordForm onSubmit={onSubmit} tooLong />);
    expect(await screen.findByText(tooLong)).toBeTruthy();

    await user.type(screen.getByLabelText('New password'), 'x');
    expect(screen.queryByText(tooLong)).toBeNull();
  });

  it('renders the persistent consequence notice unconditionally', async () => {
    renderWithProviders(<ChangePasswordForm onSubmit={vi.fn()} />, { locale: 'en' });

    expect(
      await screen.findByText(
        'Changing your password will sign you out of every other device. This device stays signed in.',
      ),
    ).toBeTruthy();
  });

  it('renders the 403 wrong-current-password server error inline', async () => {
    renderWithProviders(
      <ChangePasswordForm
        onSubmit={vi.fn()}
        serverError={{ fieldErrors: { current_password: 'That password is not correct' } }}
      />,
      { locale: 'en' },
    );

    expect(await screen.findByText('That password is not correct')).toBeTruthy();
  });

  it('gives each password field its own show/hide toggle', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ChangePasswordForm onSubmit={vi.fn()} />, { locale: 'en' });

    const current = await screen.findByLabelText('Current password');
    expect(current.getAttribute('type')).toBe('password');

    const toggles = screen.getAllByRole('button', { name: /^Show password/ });
    expect(toggles).toHaveLength(3);
    await user.click(toggles[0]!);

    expect(current.getAttribute('type')).toBe('text');
    expect(screen.getByLabelText('New password').getAttribute('type')).toBe('password');
  });

  it('disables the form while submitting', async () => {
    renderWithProviders(<ChangePasswordForm onSubmit={vi.fn()} submitting />, { locale: 'en' });

    expect((await screen.findByLabelText('Current password')).hasAttribute('disabled')).toBe(true);
  });
});
