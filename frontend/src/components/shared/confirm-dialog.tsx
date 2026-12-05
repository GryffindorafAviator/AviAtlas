import { useState } from 'react';
import type React from 'react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Spinner } from '@/components/ui/spinner';

export type ConfirmRequest = { title: string; description: React.ReactNode; action: string; destructive?: boolean; run: () => Promise<unknown> };

/**
 * One confirmation at a time for a page: `ask(request)` opens it; the action runs while the dialog shows progress,
 * and the dialog closes when it settles. Errors are left to `run` to report.
 */
export function useConfirm() {
  const [pending, setPending] = useState<ConfirmRequest | null>(null), [running, setRunning] = useState(false);
  async function confirm(event: React.MouseEvent) {
    event.preventDefault();
    if (!pending) return;
    setRunning(true);
    try { await pending.run(); } finally { setRunning(false); setPending(null); }
  }
  const dialog = (
    <AlertDialog open={!!pending} onOpenChange={open => { if (!open && !running) setPending(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{pending?.title}</AlertDialogTitle>
          <AlertDialogDescription>{pending?.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={running}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant={pending?.destructive ? 'destructive' : 'default'} disabled={running} onClick={e => void confirm(e)}>
            {running && <Spinner data-icon="inline-start" />}{pending?.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { ask: setPending, dialog };
}
