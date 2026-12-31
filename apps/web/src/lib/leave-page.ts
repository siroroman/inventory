/** Leaves the app for another site (Google sign-in). Its own module, so tests can replace it. */
export function leavePage(url: string): void {
  window.location.assign(url);
}
