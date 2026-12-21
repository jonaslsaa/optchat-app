/** The owner and its joiners must both understand persistent connected windows. */
export const PERSIST_WINDOWS = '0.16.1', MINIMUM_REMOTE = PERSIST_WINDOWS;

/** Whether a version is before another, by its three numbers: a pre-release counts as its release. */
export const older = (version: string, than: string) => {
  const [a, b] = [version, than].map(v => /(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1).map(Number) ?? [0, 0, 0]);
  return a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];
};

/** Earlier extensions discard desktop settings when saving the profile, including explicit opt-outs. */
export function computerUpdate(version?: string) {
  if (!version || older(version, '0.16.0')) return 'Computer Use needs pi-optchat 0.16.0 or later. Install or update it in Settings → General.';
}
