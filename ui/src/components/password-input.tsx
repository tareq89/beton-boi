/**
 * Every password field: an `Input` with an eye button that shows/hides the value.
 *
 * The toggle is a bare `<button>`, centred with `inset-y-0 my-auto`, on purpose.
 * `Button` presses with `translate-y-px` and `scale-95`; on a control centred
 * with `-translate-y-1/2` that press replaced the centring and the toggle jumped.
 *
 * Height is `--control-h` minus 4px so it sits inside the field's border, and the
 * `::after` gives those 4px back as hit area (44px target, design contract §6).
 *
 * Props go to the `<input>`, so it can be `FormControl`'s direct child.
 */
import { EyeIcon, EyeOffIcon } from 'lucide-react';
import * as React from 'react';

import { useTranslation } from '../i18n';
import { cn } from '../primitives/lib/utils';

import { Input, type InputProps } from './input';

export type PasswordInputProps = Omit<InputProps, 'type'> & {
  /** Field name, appended to the toggle's hidden text so several toggles on one page differ. */
  toggleName?: string;
};

export function PasswordInput({ className, toggleName, ...props }: PasswordInputProps) {
  const { t } = useTranslation();
  const [visible, setVisible] = React.useState(false);
  const Icon = visible ? EyeIcon : EyeOffIcon;

  return (
    <div className="relative w-full min-w-0">
      <Input {...props} type={visible ? 'text' : 'password'} className={cn('pe-12', className)} />
      <button
        type="button"
        disabled={props.disabled}
        aria-pressed={visible}
        aria-controls={props.id}
        className="absolute inset-y-0 end-1 my-auto flex h-[calc(var(--control-h,2rem)-0.25rem)] w-11 items-center justify-center rounded-md text-text-secondary outline-none after:absolute after:inset-x-0 after:-inset-y-[0.125rem] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        onClick={() => setVisible((current) => !current)}
      >
        <Icon className="size-4" aria-hidden="true" />
        {/* Text, not `aria-label`: a label query for "Password" must find only the input. */}
        <span className="sr-only">
          {visible ? t('passwordToggle.hide') : t('passwordToggle.show')}
          {toggleName ? `: ${toggleName}` : ''}
        </span>
      </button>
    </div>
  );
}
