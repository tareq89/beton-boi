import { Button, RoutePending } from '@biddaloy/ui/components';
import { RegionConfigProvider, useTenantRegionConfig, useTranslation } from '@biddaloy/ui/i18n';
import { FullPageShell, PageContainer } from '@biddaloy/ui/shells';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { z } from 'zod';

import { loadRouteNamespaces } from '../../../route-loaders';

import { AddUserForm } from './-add-user-dialog';

/**
 * `/staff/new` — add one staff member on their own page, like `/students/new`. The welcome
 * wizard's people step links here with `?from=welcome`, and Cancel / Close / Save then lead
 * back to the wizard instead of the staff list. Permission: `route-permissions.ts`.
 */
export const Route = createFileRoute('/_staff/staff/new')({
  staticData: { chromeless: true },
  validateSearch: z.object({ from: z.literal('welcome').optional().catch(undefined) }),
  loader: () => loadRouteNamespaces('staff'),
  pendingComponent: NewStaffPending,
  component: NewStaffPage,
});

function NewStaffPage() {
  const { t } = useTranslation('staff');
  const regionConfig = useTenantRegionConfig();
  const navigate = useNavigate();
  const fromWelcome = Route.useSearch().from === 'welcome';
  const close = () =>
    void (fromWelcome
      ? navigate({ to: '/welcome', search: { step: 'people' } })
      : navigate({ to: '/staff' }));

  return (
    <FullPageShell title={t('addUser.title')} onClose={close}>
      <RegionConfigProvider value={regionConfig}>
        <PageContainer size="narrow">
          <p className="text-text-secondary">{t('addUser.description')}</p>
          <AddUserForm
            onDone={close}
            header={null}
            cancel={
              <Button type="button" variant="outline" onClick={close}>
                {t('actions.cancel', { ns: 'common' })}
              </Button>
            }
          />
        </PageContainer>
      </RegionConfigProvider>
    </FullPageShell>
  );
}

function NewStaffPending() {
  const { t } = useTranslation('staff');
  return <RoutePending variant="form" label={t('routePending.label', { ns: 'nav' })} />;
}
