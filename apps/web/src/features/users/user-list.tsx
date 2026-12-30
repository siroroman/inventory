import { type Role, roles, type UserDto } from '@inventory/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, EllipsisVertical, Trash2, UserCheck, UserPlus, UserX } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Avatar } from '@/components/avatar';
import { ErrorState } from '@/components/error-state';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { meQueryOptions } from '@/features/auth/api';
import { problemMessage } from '@/lib/problem';
import { AddUserDialog } from './add-user-dialog';
import { changeUserRole, removeUser, setUserActive, userListQueryOptions } from './api';
import { type UserStatus, userStatus } from './user-status';

const statusVariant = { active: 'success', pending: 'info', inactive: 'neutral' } as const satisfies Record<UserStatus, string>;

type Confirm = { kind: 'deactivate' | 'remove'; user: UserDto };

/** The admin's menu on another user's row: role, deactivate or activate, and remove one who never signed in. */
function UserActions({ user, onConfirm }: { user: UserDto; onConfirm: (confirm: Confirm) => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const replace = (updated: UserDto) => {
    queryClient.setQueryData(userListQueryOptions.queryKey, (list) => list?.map((u) => (u.id === updated.id ? updated : u)));
    toast.success(t('common.saved'));
  };
  // Failures (last_admin and the like) are toasted by the query client.
  const role = useMutation({ mutationFn: (next: Role) => changeUserRole(user.id, next), onSuccess: replace });
  const activate = useMutation({ mutationFn: () => setUserActive(user.id, true), onSuccess: replace });
  const busy = role.isPending || activate.isPending;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" disabled={busy} aria-label={t('users.actionsFor', { name: user.name })}>
          <EllipsisVertical aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel className="text-sm text-muted-foreground">{t('users.role')}</DropdownMenuLabel>
        {roles.map((r) => (
          <DropdownMenuItem key={r} onSelect={() => r !== user.role && role.mutate(r)} aria-current={r === user.role ? 'true' : undefined}>
            <Check aria-hidden className={r === user.role ? '' : 'invisible'} />
            {t(`roles.${r}`)}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        {user.isActive ? (
          <DropdownMenuItem onSelect={() => onConfirm({ kind: 'deactivate', user })}>
            <UserX aria-hidden />
            {t('users.deactivate')}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => activate.mutate()}>
            <UserCheck aria-hidden />
            {t('users.activate')}
          </DropdownMenuItem>
        )}
        {!user.signedIn && (
          <DropdownMenuItem className="text-destructive" onSelect={() => onConfirm({ kind: 'remove', user })}>
            <Trash2 aria-hidden className="text-destructive" />
            {t('users.remove')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Asks before deactivating (signs the person out everywhere) or removing (for good). */
function ConfirmDialog({ confirm, onClose }: { confirm: Confirm; onClose: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { kind, user } = confirm;
  const run = useMutation({
    mutationFn: () => (kind === 'remove' ? removeUser(user.id) : setUserActive(user.id, false)),
    onSuccess: () => toast.success(t('common.saved')),
    onSettled: () => queryClient.invalidateQueries({ queryKey: userListQueryOptions.queryKey }),
  });
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogTitle>{t(`users.confirm.${kind}Title`, { name: user.name })}</AlertDialogTitle>
        <AlertDialogDescription>{t(`users.confirm.${kind}Hint`)}</AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            className={kind === 'remove' ? buttonVariants({ variant: 'destructive' }) : undefined}
            onClick={() => run.mutate()}
          >
            {t(`users.confirm.${kind}`)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function UserRow({ user, isMe, onConfirm }: { user: UserDto; isMe: boolean; onConfirm: (confirm: Confirm) => void }) {
  const { t } = useTranslation();
  const status = userStatus(user);
  return (
    <li className="flex items-center gap-3 px-4 py-3 md:px-5">
      <Avatar name={user.name} email={user.email} className={user.isActive ? undefined : 'opacity-50'} />
      <div className="flex min-w-0 flex-1 flex-col gap-1 md:flex-row md:items-center md:gap-4">
        <div className="min-w-0 md:flex-1">
          <p className="flex items-center gap-2 truncate text-[15px] font-semibold">
            <span className="truncate">{user.name}</span>
            {isMe && <Badge variant="neutral">{t('users.me')}</Badge>}
          </p>
          <p className="truncate text-sm text-muted-foreground">{user.email}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 md:w-72 md:justify-end">
          <span className="text-sm">{t(`roles.${user.role}`)}</span>
          <Badge variant={statusVariant[status]}>{t(`users.status.${status}`)}</Badge>
        </div>
      </div>
      {/* The own row keeps the space of the menu, so the columns line up. */}
      <div className="flex size-11 shrink-0 items-center justify-center">
        {!isMe && <UserActions user={user} onConfirm={onConfirm} />}
      </div>
    </li>
  );
}

function ListSkeleton() {
  const { t } = useTranslation();
  return (
    <div role="status" aria-label={t('states.loading')} className="flex flex-col gap-3">
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

/** `/users`: every account and what admins can do with it (SPEC §3.8). Admins only; the API checks too. */
export function UserList() {
  const { t } = useTranslation();
  const { data: me } = useQuery(meQueryOptions);
  const isAdmin = me?.role === 'admin';
  const query = useQuery({ ...userListQueryOptions, enabled: isAdmin });
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  let body: ReactNode;
  if (!isAdmin) {
    body = <ErrorState title={t('errors.forbidden')} message={t('users.adminsOnly')} />;
  } else if (query.data) {
    const pending = query.data.filter((u) => userStatus(u) === 'pending').length;
    body = (
      <>
        <p className="text-sm text-muted-foreground">
          {t('users.count', { count: query.data.length })}
          {pending > 0 && ` · ${t('users.pendingCount', { count: pending })}`}
        </p>
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {query.data.map((user) => (
            <UserRow key={user.id} user={user} isMe={user.id === me?.id} onConfirm={setConfirm} />
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">{t('users.googleHint')}</p>
      </>
    );
  } else if (query.isError) {
    body = <ErrorState message={problemMessage(query.error)} onRetry={() => void query.refetch()} />;
  } else {
    body = <ListSkeleton />;
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t('users.title')}</h1>
        {isAdmin && (
          <Button onClick={() => setAdding(true)}>
            <UserPlus aria-hidden />
            {t('users.add.open')}
          </Button>
        )}
      </div>
      {body}
      {adding && <AddUserDialog onClose={() => setAdding(false)} />}
      {confirm && <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />}
    </div>
  );
}
