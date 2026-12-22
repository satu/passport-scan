// Encrypts and decrypts with the key that follows the # in the link. Browsers keep that part to
// themselves, so nothing between the two phones can read the details.
const toText = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const toBytes = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));

export const key = /^#[0-9a-f]{32}$/.test(location.hash)
  ? crypto.subtle.importKey('raw', Uint8Array.from(location.hash.slice(1).match(/../g), h => parseInt(h, 16)), 'AES-GCM', false, ['encrypt', 'decrypt'])
  : null; // the link was cut short

export async function seal(details) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const box = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key, new TextEncoder().encode(JSON.stringify(details)));
  return toText(new Uint8Array([...iv, ...new Uint8Array(box)]));
}

export async function unseal(text) {
  const bytes = toBytes(text);
  const box = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await key, bytes.slice(12));
  return JSON.parse(new TextDecoder().decode(box));
}
