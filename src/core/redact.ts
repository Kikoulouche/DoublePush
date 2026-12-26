/** Characters shown instead of a secret. The length is constant, so it reveals nothing. */
export const MASK = '••••••••';

/** Removes the credentials embedded in any URL of a text. */
export function redactUrls(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, (whole, scheme: string) =>
    /^ssh:\/\/[\w.-]+@$/i.test(whole) ? whole : `${scheme}${MASK}@`,
  );
}
