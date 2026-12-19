// The iPhone app injects window.afoNative at document start. On the web it is absent and this is null.
export const native = (typeof window !== 'undefined' && window.afoNative) || null;

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// A fresh random nonce, as 32 random bytes in base64url.
export const newNonce = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

// base64url(SHA-256(UTF-8 of text)) with no padding: what the server compares with the token's nonce claim.
export async function sha256b64url(text) {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}
