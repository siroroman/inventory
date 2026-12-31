import type { CreateUserBody, Role } from '@inventory/shared';
import { queryOptions } from '@tanstack/react-query';
import { api, unwrap } from '@/lib/api';

/** Every user by name, deactivated ones too. Admins only; there are a handful, so no paging. */
export const userListQueryOptions = queryOptions({
  queryKey: ['users'],
  queryFn: async () => (await unwrap(api.api.v1.users.$get())).items,
});

export const createUser = (body: CreateUserBody) => unwrap(api.api.v1.users.$post({ json: body }));

export const changeUserRole = (id: string, role: Role) =>
  unwrap(api.api.v1.users[':id'].$patch({ param: { id }, json: { role } }));

export const setUserActive = (id: string, isActive: boolean) =>
  unwrap(api.api.v1.users[':id'].$patch({ param: { id }, json: { isActive } }));

/** Only for a user who never signed in; the API answers `user_signed_in` otherwise. */
export const removeUser = (id: string) => unwrap(api.api.v1.users[':id'].$delete({ param: { id } }));
