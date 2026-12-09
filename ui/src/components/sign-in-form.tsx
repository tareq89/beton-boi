/**
 * The living version of the "SchoolManager Client UI" design project's
 * `templates/sign-in` mockup — originally [8.9.4], restyled to the card /
 * brand-mark / icon-alert mockup approved after it (see
 * `ui/CONTRIBUTING.md`'s "Design before you build"). Presentational and
 * validation only, no network: `client-admin/src/routes/login.tsx` owns the
 * `useMutation` calling `ui/src/hooks/auth.ts`'s `login()` and the redirect
 * on success, so this component (and its Storybook states below) stays the
 * one sign-in surface the app shares, staff and guardian alike.
 *
 * One field, not two: the mockup's whole point is that a user shouldn't
 * have to decide "is this my email or my phone?" themselves —
 * `detectLoginIdentifier` (`ui/src/utils/login-identifier.ts`) does that,
 * against the active `RegionConfig` so phone-shape validation matches
 * whichever region a locale-only, pre-tenant login page can know about
 * (see `login.tsx`'s own comment on why `RegionConfigProvider` gets no
 * `value` override here).
 */
import { zodResolver } from '@hookform/resolvers/zod';
import * as React from 'react';
import type { ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { useRegionConfig, useTranslation } from '../i18n';
import { cn } from '../primitives/lib/utils';
import { detectLoginIdentifier } from '../utils';

import { useInsideAuthLayout } from './auth-layout';
import { Wordmark } from './brand-mark';
import { Button } from './button';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from './form-field';
import { Input } from './input';
import { PasswordInput } from './password-input';

export type SignInCredentials = ({ email: string } | { phone: string }) & { password: string };

export interface SignInFormError {
  message: string;
  /** `'status'` for the calm, non-alarming rate-limit case the AC asks
   * for; `'alert'` for an actual failure (wrong credentials, no
   * membership). Drives both the ARIA live-region politeness and the
   * banner's color. */
  tone: 'status' | 'alert';
}

export interface SignInFormProps {
  onSubmit: (credentials: SignInCredentials) => void;
  loading?: boolean;
  error?: SignInFormError | null;
  /** Consumer-owned destination — `ui/` cannot know the route tree, same
   * reasoning as `UserMenu.profileItem` (`user-menu.tsx`). Rendered under
   * the submit button, right-aligned; `client-admin/src/routes/login.tsx`
   * passes a `<Link to="/forgot-password">`. */
  secondaryAction?: ReactNode;
  /** Heading element; a page with its own `<h1>` (the demo login) passes `h2`. */
  headingLevel?: 'h1' | 'h2';
}

interface SignInFormValues {
  identifier: string;
  password: string;
}

/** Decorative, `aria-hidden` — the adjacent `<span>{error.message}</span>`
 * is the only thing a screen reader announces for the banner. */
function AlertIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      className="mt-0.5 size-[1.125rem] shrink-0"
    >
      <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10 6.5v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="10" cy="13.25" r="0.9" fill="currentColor" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      className="mt-0.5 size-[1.125rem] shrink-0"
    >
      <path
        d="M10 5.5v5l3 2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function SignInForm({
  onSubmit,
  loading = false,
  error = null,
  secondaryAction,
  headingLevel: Heading = 'h1',
}: SignInFormProps) {
  const { t } = useTranslation('auth');
  // Inside <AuthLayout> the layout owns the logo and the card.
  const framed = !useInsideAuthLayout();
  const regionConfig = useRegionConfig();

  // Rebuilt whenever the region changes (a locale switch mid-session) so
  // the identifier check always validates against the *current* phone
  // shape, not whatever region was active when the form first mounted.
  const schema = React.useMemo(
    () =>
      z.object({
        identifier: z
          .string()
          .trim()
          .min(1, t('identifier.required'))
          .refine(
            (value) => detectLoginIdentifier(value, regionConfig).kind !== 'invalid',
            t('identifier.invalid'),
          ),
        password: z.string().min(1, t('password.required')),
      }),
    [regionConfig, t],
  );

  const form = useForm<SignInFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { identifier: '', password: '' },
    mode: 'onBlur',
    reValidateMode: 'onBlur',
  });

  function handleValidSubmit(values: SignInFormValues): void {
    const identifier = detectLoginIdentifier(values.identifier, regionConfig);
    // Unreachable once the schema's own refine has passed — narrows the
    // union for the compiler rather than adding a real branch.
    if (identifier.kind === 'invalid') return;

    onSubmit(
      identifier.kind === 'email'
        ? { email: identifier.email, password: values.password }
        : { phone: identifier.phone, password: values.password },
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {framed && (
        <div className="flex justify-center">
          <Wordmark />
        </div>
      )}

      <Form {...form}>
        <form
          onSubmit={(event) => void form.handleSubmit(handleValidSubmit)(event)}
          noValidate
          className={cn(
            'flex flex-col gap-6',
            framed && 'rounded-lg border border-border-subtle bg-card p-8',
          )}
        >
          <div>
            <Heading className="text-h1 text-balance">{t('heading')}</Heading>
            <p className="mt-0.5 text-text-secondary">{t('subtext')}</p>
          </div>

          {error && (
            <div
              role={error.tone === 'alert' ? 'alert' : 'status'}
              className={cn(
                'flex items-start gap-2.5 rounded-md p-3 text-sm',
                error.tone === 'alert'
                  ? 'bg-status-overdue-bg text-status-overdue-fg'
                  : 'bg-status-due-bg text-status-due-fg',
              )}
            >
              {error.tone === 'alert' ? <AlertIcon /> : <ClockIcon />}
              <span>{error.message}</span>
            </div>
          )}

          <div className="flex flex-col gap-4">
            <FormField
              control={form.control}
              name="identifier"
              render={({ field }) => (
                <FormItem>
                  <FormLabel htmlFor="sign-in-identifier">{t('identifier.label')}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      id="sign-in-identifier"
                      autoComplete="username"
                      placeholder={t('identifier.placeholder')}
                      disabled={loading}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel htmlFor="sign-in-password">{t('password.label')}</FormLabel>
                  <FormControl>
                    <PasswordInput
                      {...field}
                      id="sign-in-password"
                      autoComplete="current-password"
                      disabled={loading}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          <Button type="submit" loading={loading} className="w-full">
            {loading ? t('submit.loading') : t('submit.action')}
          </Button>

          {secondaryAction && <div className="text-end text-sm">{secondaryAction}</div>}
        </form>
      </Form>
    </div>
  );
}
