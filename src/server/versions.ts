/** Remote work needs crash-safe report delivery and an explicit signal to restore deleted memory. */
export const MINIMUM_REMOTE = '0.14.1';

/** Whether a version is before another, by its three numbers: a pre-release counts as its release. */
export const older = (version: string, than: string) => {
  const [a, b] = [version, than].map(v => /(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1).map(Number) ?? [0, 0, 0]);
  return a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];
};
