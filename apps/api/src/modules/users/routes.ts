import { createUserBody, idParam, updateUserBody, userListSchema, userSchema } from '@inventory/shared';
import { defineRoute, jsonContent } from '../../http/route.ts';
import { createRouter } from '../../http/router.ts';
import { toUserDto } from './dto.ts';
import type { UserService } from './service.ts';

const list = defineRoute({
  method: 'get',
  path: '/users',
  minRole: 'admin',
  tags: ['users'],
  summary: 'List every user by name, deactivated ones too',
  responses: { 200: { description: 'The users', content: jsonContent(userListSchema) } },
});

const create = defineRoute({
  method: 'post',
  path: '/users',
  minRole: 'admin',
  tags: ['users'],
  summary: 'Add a person, who signs in with the Google account of that address (no email is sent); the address must not have a user yet, ignoring case',
  request: { body: { required: true, content: jsonContent(createUserBody) } },
  errors: [409],
  responses: { 201: { description: 'The new user, not signed in yet', content: jsonContent(userSchema) } },
});

const update = defineRoute({
  method: 'patch',
  path: '/users/{id}',
  minRole: 'admin',
  tags: ['users'],
  summary: 'Change a role, or deactivate or reactivate an account (deactivating ends its sessions); not your own, and not the last active admin',
  request: { params: idParam, body: { required: true, content: jsonContent(updateUserBody) } },
  errors: [404, 409],
  responses: { 200: { description: 'The updated user', content: jsonContent(userSchema) } },
});

const remove = defineRoute({
  method: 'delete',
  path: '/users/{id}',
  minRole: 'admin',
  tags: ['users'],
  summary: 'Remove for good a user who never signed in; anyone who did is deactivated instead (user_signed_in); not your own',
  request: { params: idParam },
  errors: [404, 409],
  responses: { 204: { description: 'The user is gone' } },
});

/** Managing users, for admins. Mounted under /api/v1. */
export function createUserRoutes(users: UserService) {
  return createRouter()
    .openapi(list, async (c) => {
      const rows = await users.list(c.get('actor'));
      return c.json({ items: rows.map(toUserDto) }, 200);
    })
    .openapi(create, async (c) => {
      const row = await users.create(c.get('actor'), c.req.valid('json'));
      return c.json(toUserDto(row), 201);
    })
    .openapi(update, async (c) => {
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      const actor = c.get('actor');
      const row = 'role' in body ? await users.changeRole(actor, id, body.role) : await users.setActive(actor, id, body.isActive);
      return c.json(toUserDto(row), 200);
    })
    .openapi(remove, async (c) => {
      await users.remove(c.get('actor'), c.req.valid('param').id);
      return c.body(null, 204);
    });
}
