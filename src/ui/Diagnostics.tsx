import { MessagesSquareIcon } from 'lucide-react';
import { useState } from 'react';
import type { Snapshot } from './diagnostics.ts';
import { app, askProfile, useApp } from './store.ts';
import { Button, CopyButton } from './ui.tsx';

/** Open a draft, never a prompt. If the window can't open, leave the error and its copy button in reach. */
export function Diagnostics({ snapshot, onOpen }: { snapshot: Snapshot; onOpen?: () => void }) {
  const profile = askProfile(useApp()), [opening, setOpening] = useState(false);
  const ask = async () => {
    setOpening(true);
    try { if (await app.askAgent(snapshot.draft)) onOpen?.(); }
    finally { setOpening(false); }
  };
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {profile && <Button variant="outline" size="xs" title="Review a draft in a new connected window" disabled={opening} onClick={() => void ask()}><MessagesSquareIcon />Ask my agent</Button>}
      <CopyButton label="Copy diagnostics" text={snapshot.text}>{!profile && 'Copy diagnostics'}</CopyButton>
    </div>
  );
}
