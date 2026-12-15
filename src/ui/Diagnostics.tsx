import { MessagesSquareIcon } from 'lucide-react';
import { useState } from 'react';
import { askProfile, setupDiagnostic } from './diagnostics.ts';
import { app, useApp } from './store.ts';
import { Button, CopyButton } from './ui.tsx';

/** Open a draft, never a prompt. If the window can't open, leave the error and its copy button in reach. */
export function Diagnostics({ snapshot, onOpen }: { snapshot: { text: string; draft: string }; onOpen?: () => void }) {
  const profile = askProfile(useApp()), [opening, setOpening] = useState(false);
  const ask = async () => {
    if (!profile) return;
    setOpening(true);
    try {
      // The user may have started an import in a terminal since this page opened.
      const status = await app.readImport(profile);
      if (status?.state === 'idle' && askProfile(app.state) === profile && await app.newWindow(profile, snapshot.draft)) onOpen?.();
    } finally { setOpening(false); }
  };
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {profile && <Button variant="outline" size="xs" title="Review a draft in a new connected window" disabled={opening} onClick={() => void ask()}><MessagesSquareIcon />Ask my agent</Button>}
      <CopyButton label="Copy diagnostics" text={snapshot.text}>{!profile && 'Copy diagnostics'}</CopyButton>
    </div>
  );
}

export function SetupDiagnostics({ onOpen }: { onOpen?: () => void }) {
  const { setup } = useApp(), job = setup?.job;
  return setup && job?.state === 'failed' && <Diagnostics snapshot={setupDiagnostic(setup, job)} onOpen={onOpen} />;
}
