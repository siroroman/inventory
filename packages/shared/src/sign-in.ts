import { z } from 'zod';

/** What the login page may offer, from the public `GET /sign-in-options`. */
export const signInOptionsSchema = z.object({
  /** Google sign-in is configured (GOOGLE_CLIENT_ID and _SECRET on the API). */
  google: z.boolean(),
});
export type SignInOptions = z.infer<typeof signInOptionsSchema>;
