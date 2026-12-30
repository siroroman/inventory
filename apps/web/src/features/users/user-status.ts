import type { UserDto } from '@inventory/shared';

export type UserStatus = 'active' | 'pending' | 'inactive';

/** Deactivated wins: a deactivated user who never signed in still cannot. */
export function userStatus(user: Pick<UserDto, 'isActive' | 'signedIn'>): UserStatus {
  if (!user.isActive) return 'inactive';
  return user.signedIn ? 'active' : 'pending';
}
