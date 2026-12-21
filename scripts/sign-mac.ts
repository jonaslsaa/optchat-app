import { signAsync, type SignOptions } from '@electron/osx-sign';

/** SHA-1 fingerprint of the long-lived self-signed release certificate (`CN=OptChat Self-Signed`). Pinned here so macOS builds
 * signed in CI keep a stable Designated Requirement across updates, preserving TCC grants (Documents, Desktop, Downloads, etc.)
 * without requiring an Apple Developer ID. */
export const RELEASE_IDENTITY = '9833A34FC2549012F016551E27E3E3270F87F8C4';

/** electron-builder's `mac.sign` (electron-builder.yml): when `CSC_LINK` is provided, electron-builder imports the `.p12` into a
 * temporary keychain and passes it in `opts.keychain`, even though its own identity discovery skips untrusted self-signed certs.
 * We sign once bottom-up with the pinned certificate fingerprint and `identityValidation: false`; local `npm run dist` runs
 * without `CSC_LINK` keep ad-hoc signing (`-`). */
export async function sign(opts: SignOptions): Promise<void> {
  if (process.env.CSC_LINK) {
    if (!opts.keychain) throw new Error('CSC_LINK is set, but no temporary signing keychain was provided by electron-builder.');
    await signAsync({ ...opts, identity: RELEASE_IDENTITY, identityValidation: false });
    return;
  }
  await signAsync({ ...opts, identity: '-', identityValidation: false });
}

export default sign;
