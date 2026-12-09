/**
 * [8.11.8]'s Add-user dialog — `POST /users` creates the account *and*
 * its membership in the active school in one transaction
 * (`UserService.create`). Built on react-hook-form (`useForm`) so name
 * and role errors sit under their own fields.
 * A 409 (the contact belongs to an account — accounts are global, not
 * per-school) renders its own inline message instead of the generic one.
 */
import { STAFF_ROLES, UserRole } from '@biddaloy/shared';
import { ApiError } from '@biddaloy/ui/api';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
  PhoneInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from '@biddaloy/ui/components';
import {
  useActiveTenant,
  useCreateUser,
  useRequestStaffJoin,
  type JoinRequestInput,
  type UserRoleFilter,
} from '@biddaloy/ui/hooks';
import { useRegionConfig, useTranslation } from '@biddaloy/ui/i18n';
import * as React from 'react';
import { useForm } from 'react-hook-form';

export interface AddUserDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** SUPER_ADMIN is a platform role: `POST /users` always refuses it (#731). */
const ASSIGNABLE_ROLES = STAFF_ROLES.filter((r) => r !== UserRole.SUPER_ADMIN);

interface AddUserValues {
  full_name: string;
  email: string;
  phone: string;
  role: string;
}

const EMPTY: AddUserValues = { full_name: '', email: '', phone: '', role: '' };

/** [68.2.02] `POST /users` 409s with `ACCOUNT_EXISTS` when the contact already belongs to an
 * account; `POST /users/join-requests` 409s with `ALREADY_MEMBER` when they are staff here. */
function hasCode(error: unknown, code: string): boolean {
  return error instanceof ApiError && error.details?.code === code;
}

/**
 * The add-staff form and its create / join-request logic, shared by the dialog on the staff
 * list and the full page at `/staff/new`. `onDone` runs after the account is created or the
 * join request is sent; `header` and `cancel` are the parts that differ per host.
 */
export function AddUserForm({
  onDone,
  header,
  cancel,
}: {
  onDone: () => void;
  header: React.ReactNode;
  cancel: React.ReactNode;
}) {
  const { t } = useTranslation('staff');
  const regionConfig = useRegionConfig();
  const tenantId = useActiveTenant();
  const createUser = useCreateUser();
  const requestJoin = useRequestStaffJoin();
  const form = useForm<AddUserValues>({ defaultValues: EMPTY });
  // Where a clash message goes. The server never says which contact clashed (Rule 23), so
  // it sits under phone only when phone is the only contact typed.
  const [clashField, setClashField] = React.useState<'email' | 'phone'>('email');

  function handleSubmit(values: AddUserValues) {
    if (tenantId === null) return;
    createUser.mutate(
      {
        full_name: values.full_name.trim(),
        ...(values.email.trim() !== '' ? { email: values.email.trim() } : {}),
        ...(values.phone.trim() !== '' ? { phone: values.phone.trim() } : {}),
        role: values.role as UserRoleFilter,
      },
      {
        onSuccess: onDone,
        // A 409 (duplicate email) sits under the email field; anything else
        // keeps the generic alert above the footer.
        onError: (error) => {
          if (error instanceof ApiError && error.statusCode === 409) {
            const field =
              values.email.trim() === '' && values.phone.trim() !== '' ? 'phone' : 'email';
            setClashField(field);
            form.setError(field, {
              message: hasCode(error, 'ACCOUNT_EXISTS')
                ? t('addUser.accountExists')
                : t('addUser.errorDuplicateEmail'),
            });
          }
        },
      },
    );
  }

  const alreadyMember = hasCode(requestJoin.error, 'ALREADY_MEMBER');
  const genericError =
    (createUser.isError &&
      !(createUser.error instanceof ApiError && createUser.error.statusCode === 409)) ||
    (requestJoin.isError && !alreadyMember);
  const offerJoinRequest = hasCode(createUser.error, 'ACCOUNT_EXISTS') && !alreadyMember;

  /** A contact edit makes any earlier answer stale: drop it, with the join offer it brought. */
  function contactEdited(field: 'email' | 'phone') {
    form.clearErrors(field);
    // The "email or phone" error sits under email; typing a phone answers it too.
    if (field === 'phone') form.clearErrors('email');
    createUser.reset();
    requestJoin.reset();
  }

  function sendJoinRequest() {
    const { email, phone, role } = form.getValues();
    requestJoin.mutate(
      {
        ...(email.trim() !== '' ? { email: email.trim() } : {}),
        ...(phone.trim() !== '' ? { phone: phone.trim() } : {}),
        role: role as JoinRequestInput['role'],
      },
      {
        onSuccess: () => {
          toast.success(t('addUser.joinRequestSent'));
          onDone();
        },
        // Already staff here: retrying can never work, so say why under the field.
        onError: (error) => {
          if (hasCode(error, 'ALREADY_MEMBER')) {
            form.setError(clashField, { message: t('addUser.alreadyMember') });
          }
        },
      },
    );
  }

  const joinButton = (
    <Button
      type="button"
      variant="outline"
      className="self-start"
      loading={requestJoin.isPending}
      onClick={sendJoinRequest}
    >
      {t('addUser.sendJoinRequest')}
    </Button>
  );

  return (
    <Form {...form}>
      <form
        onSubmit={(event) => void form.handleSubmit(handleSubmit)(event)}
        className="flex flex-col gap-4"
        noValidate
      >
        {header}

        <FormField
          control={form.control}
          name="full_name"
          rules={{
            validate: (v) => v.trim() !== '' || t('addUser.errorNameRequired'),
          }}
          render={({ field }) => (
            <FormItem>
              <FormLabel htmlFor="add-user-name" required>
                {t('addUser.nameLabel')}
              </FormLabel>
              <FormControl>
                <Input id="add-user-name" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="email"
          rules={{
            // The invitation goes by email or SMS, so one of the two is needed.
            validate: (v) =>
              v.trim() !== '' ||
              form.getValues('phone').trim() !== '' ||
              t('addUser.errorContactRequired'),
          }}
          render={({ field }) => (
            <FormItem>
              <FormLabel htmlFor="add-user-email">{t('addUser.emailLabel')}</FormLabel>
              <FormControl>
                <Input
                  id="add-user-email"
                  type="email"
                  {...field}
                  onChange={(event) => {
                    contactEdited('email');
                    field.onChange(event);
                  }}
                />
              </FormControl>
              <FormMessage />
              {offerJoinRequest && clashField === 'email' && joinButton}
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="phone"
          render={({ field }) => (
            <FormItem>
              <FormLabel htmlFor="add-user-phone">{t('addUser.phoneLabel')}</FormLabel>
              <FormControl>
                <PhoneInput
                  id="add-user-phone"
                  value={field.value}
                  config={regionConfig}
                  onValueChange={(value) => {
                    contactEdited('phone');
                    field.onChange(value);
                  }}
                />
              </FormControl>
              <FormMessage />
              {offerJoinRequest && clashField === 'phone' && joinButton}
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="role"
          rules={{ validate: (v) => v !== '' || t('addUser.errorRoleRequired') }}
          render={({ field }) => (
            <FormItem>
              <FormLabel htmlFor="add-user-role" required helpId="people.staff.field.role">
                {t('addUser.roleLabel')}
              </FormLabel>
              <Select value={field.value} onValueChange={field.onChange}>
                <FormControl>
                  <SelectTrigger id="add-user-role">
                    <SelectValue placeholder={t('form.selectPlaceholder', { ns: 'common' })}>
                      {field.value ? t(`roles.${field.value}`) : undefined}
                    </SelectValue>
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {ASSIGNABLE_ROLES.map((staffRole) => (
                    <SelectItem key={staffRole} value={staffRole}>
                      <span className="flex flex-col">
                        <span>{t(`roles.${staffRole}`)}</span>
                        <span className="text-caption text-text-secondary">
                          {t(`roleDescriptions.${staffRole}`)}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />

        {genericError && (
          <p role="alert" className="text-caption text-destructive">
            {t('addUser.errorMessage')}
          </p>
        )}

        <DialogFooter>
          {cancel}
          <Button type="submit" loading={createUser.isPending}>
            {createUser.isPending ? t('addUser.saving') : t('addUser.save')}
          </Button>
        </DialogFooter>
      </form>
    </Form>
  );
}

export function AddUserDialog({ open, onOpenChange }: AddUserDialogProps) {
  const { t } = useTranslation('staff');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" closeLabel={t('actions.close', { ns: 'common' })}>
        {/* Mounted only while open, so every opening starts from an empty form. */}
        <AddUserForm
          onDone={() => onOpenChange(false)}
          header={
            <DialogHeader>
              <DialogTitle>{t('addUser.title')}</DialogTitle>
              <DialogDescription>{t('addUser.description')}</DialogDescription>
            </DialogHeader>
          }
          cancel={
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t('actions.cancel', { ns: 'common' })}
              </Button>
            </DialogClose>
          }
        />
      </DialogContent>
    </Dialog>
  );
}
