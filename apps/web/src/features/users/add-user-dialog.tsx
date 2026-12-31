import { type CreateUserBody, createUserBody, type Role, roles, type UserDto } from '@inventory/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { ApiError } from '@/lib/api';
import { problemMessage } from '@/lib/problem';
import { createUser, userListQueryOptions } from './api';

type Field = 'email' | 'name';
type FieldErrors = Partial<Record<Field, string>>;

/** The field the shared schema rejected first, as a Czech message. */
function fieldErrors(values: { email: string; name: string; role: Role }, t: (key: 'users.add.emailInvalid' | 'users.add.nameRequired') => string) {
  const parsed = createUserBody.safeParse(values);
  if (parsed.success) return { body: parsed.data, errors: {} as FieldErrors };
  const errors: FieldErrors = {};
  for (const issue of parsed.error.issues) {
    if (issue.path[0] === 'email') errors.email = t('users.add.emailInvalid');
    if (issue.path[0] === 'name') errors.name = t('users.add.nameRequired');
  }
  return { body: null, errors };
}

/**
 * "Přidat uživatele": email, name and role. No email is sent (SPEC §2): once saved, the dialog says
 * to tell the person to sign in with the Google account of that address.
 */
export function AddUserDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const ids = { email: useId(), name: useId(), role: useId() };
  const [values, setValues] = useState<{ email: string; name: string; role: Role }>({ email: '', name: '', role: 'read' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [added, setAdded] = useState<UserDto | null>(null);

  const save = useMutation({
    mutationFn: (body: CreateUserBody) => createUser(body),
    meta: { silentError: true },
    onSuccess: (user) => {
      queryClient.setQueryData(userListQueryOptions.queryKey, (list) => list && [...list, user]);
      void queryClient.invalidateQueries({ queryKey: userListQueryOptions.queryKey });
      toast.success(t('common.saved'));
      setAdded(user);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'email_taken') setErrors({ email: problemMessage(error) });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const { body, errors: found } = fieldErrors(values, t);
    setErrors(found);
    if (body) save.mutate(body);
  };
  const set = (field: keyof typeof values) => (event: { target: { value: string } }) => {
    setValues((current) => ({ ...current, [field]: event.target.value }));
    if (field !== 'role') setErrors((current) => ({ ...current, [field]: undefined }));
  };
  const emailTaken = save.error instanceof ApiError && save.error.code === 'email_taken';
  const failure = save.isError && !emailTaken ? problemMessage(save.error) : null;

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent>
        {added ? (
          <>
            <DialogTitle className="flex items-center gap-2">
              <CircleCheck aria-hidden className="size-5 text-success" />
              {t('users.add.doneTitle')}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="flex flex-col gap-2">
                <p>{t('users.add.doneHint', { name: added.name })}</p>
                <p className="rounded-md bg-muted px-3 py-2 font-medium break-all text-foreground">{added.email}</p>
              </div>
            </DialogDescription>
            <DialogFooter>
              <Button type="button" onClick={onClose} autoFocus>
                {t('common.close')}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogTitle>{t('users.add.title')}</DialogTitle>
            <DialogDescription>{t('users.add.hint')}</DialogDescription>
            <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={ids.email} className="text-sm font-medium">
                  {t('users.add.email')}
                </label>
                <Input
                  id={ids.email}
                  type="email"
                  autoComplete="off"
                  autoFocus
                  value={values.email}
                  onChange={set('email')}
                  aria-invalid={errors.email ? true : undefined}
                  aria-describedby={errors.email ? `${ids.email}-error` : undefined}
                />
                {errors.email && (
                  <p id={`${ids.email}-error`} className="text-sm text-destructive">
                    {errors.email}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={ids.name} className="text-sm font-medium">
                  {t('users.add.name')}
                </label>
                <Input
                  id={ids.name}
                  autoComplete="off"
                  maxLength={120}
                  value={values.name}
                  onChange={set('name')}
                  aria-invalid={errors.name ? true : undefined}
                  aria-describedby={errors.name ? `${ids.name}-error` : undefined}
                />
                {errors.name && (
                  <p id={`${ids.name}-error`} className="text-sm text-destructive">
                    {errors.name}
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={ids.role} className="text-sm font-medium">
                  {t('users.role')}
                </label>
                <Select id={ids.role} value={values.role} onChange={set('role')}>
                  {roles.map((role) => (
                    <option key={role} value={role}>
                      {t(`roles.${role}`)}
                    </option>
                  ))}
                </Select>
                <p className="text-sm text-muted-foreground">{t(`users.roleHint.${values.role}`)}</p>
              </div>
              {failure && (
                <p role="alert" className="text-sm text-destructive">
                  {failure}
                </p>
              )}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
                  {t('common.cancel')}
                </Button>
                <Button type="submit" disabled={save.isPending}>
                  {t('users.add.submit')}
                </Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
