import { useEffect, useState, type FormEvent } from 'react';
import { CircleAlert, CircleCheck, ExternalLink, FileText, Search } from 'lucide-react';
import {
  ApiError, checkIntegration, listIntegrations, notionDestinations, previewExport, runExport,
  type ExportDestination, type ExportPreview, type ExportRecord, type IntegrationStatus,
} from '@/api';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group';
import { Spinner } from '@/components/ui/spinner';
import { plural } from '@/lib/format';
import { cn } from '@/lib/utils';

function Setup({ status }: { status: IntegrationStatus }) {
  return (
    <Alert>
      <CircleAlert />
      <AlertTitle>Connect Notion first</AlertTitle>
      <AlertDescription>
        <p>Create an internal integration in Notion (Settings → Connections → Develop or manage integrations), then add its
          secret to <code>backend/.env</code> as <code>{status.missing[0] ?? 'NOTION_TOKEN'}</code> and restart the backend.
          In Notion, share the page you want to export to with the integration (page menu → Connections).</p>
      </AlertDescription>
    </Alert>
  );
}

function Destinations({ value, onChange }: { value: ExportDestination | null; onChange: (d: ExportDestination) => void }) {
  const [query, setQuery] = useState(''), [items, setItems] = useState<ExportDestination[] | null>(null);
  const [loading, setLoading] = useState(false), [error, setError] = useState('');
  async function search(q: string) {
    setLoading(true); setError('');
    try { setItems((await notionDestinations(q)).items); }
    catch (e) { setError((e as Error).message); setItems(null); }
    finally { setLoading(false); }
  }
  useEffect(() => { void search(''); }, []);
  function submit(event: FormEvent) { event.preventDefault(); void search(query); }
  return (
    <Field>
      <FieldLabel htmlFor="export-destination-search">Notion page</FieldLabel>
      <FieldDescription>The export is added as a new page inside the page you choose. Only pages shared with the integration are listed.</FieldDescription>
      <form onSubmit={submit}>
        <InputGroup>
          <InputGroupAddon><Search /></InputGroupAddon>
          <InputGroupInput id="export-destination-search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search page titles" maxLength={200} />
          <InputGroupAddon align="inline-end"><InputGroupButton type="submit" size="sm" disabled={loading}>Search</InputGroupButton></InputGroupAddon>
        </InputGroup>
      </form>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {loading && !items && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />Loading pages…</p>}
      {items && !items.length && <p className="text-sm text-muted-foreground">No pages found. Share a page with the integration in Notion, then search again.</p>}
      {!!items?.length && (
        <div role="radiogroup" aria-label="Notion page" className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded-lg border p-1">
          {items.map(item => (
            <button key={item.id} type="button" role="radio" aria-checked={value?.id === item.id} onClick={() => onChange(item)}
              className={cn('flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                value?.id === item.id && 'bg-accent text-accent-foreground')}>
              <FileText aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate">{item.title}</span>
            </button>
          ))}
        </div>
      )}
    </Field>
  );
}

/** Choose a Notion page, preview exactly what will be written, then confirm. */
export function ExportDialog({ open, onOpenChange, noteIds }: { open: boolean; onOpenChange: (open: boolean) => void; noteIds: string[] }) {
  const [status, setStatus] = useState<IntegrationStatus | null>(null), [statusError, setStatusError] = useState('');
  const [destination, setDestination] = useState<ExportDestination | null>(null), [title, setTitle] = useState('');
  const [preview, setPreview] = useState<ExportPreview | null>(null), [again, setAgain] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'export' | null>(null), [error, setError] = useState('');
  const [done, setDone] = useState<{ record: ExportRecord; written: boolean } | null>(null);

  useEffect(() => {
    if (!open) return;
    setPreview(null); setDone(null); setError(''); setAgain(false); setStatus(null); setStatusError('');
    listIntegrations()
      .then(async list => {
        const notion = list.find(s => s.name === 'notion') ?? null;
        setStatus(notion?.configured ? await checkIntegration('notion') : notion);
      })
      .catch(e => setStatusError((e as Error).message));
  }, [open]);
  // A different page or title needs a new preview.
  useEffect(() => { setPreview(null); setAgain(false); }, [destination?.id, title]);

  async function showPreview() {
    setBusy('preview'); setError('');
    try { setPreview(await previewExport({ note_ids: noteIds, title: title.trim() || undefined, destination_id: destination?.id })); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  }
  async function confirm() {
    if (!preview || !destination) return;
    setBusy('export'); setError('');
    try {
      const result = await runExport({ note_ids: noteIds, title: title.trim() || undefined, destination_id: destination.id,
        content_hash: preview.content_hash, allow_duplicate: again });
      setDone({ record: result.export, written: result.written });
    } catch (e) {
      setError((e as Error).message);
      if (e instanceof ApiError && e.status === 409) setPreview(null);  // changed since the preview
    } finally { setBusy(null); }
  }

  const ready = status?.state === 'connected';
  return (
    <Dialog open={open} onOpenChange={o => { if (!busy) onOpenChange(o); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Export to Notion</DialogTitle>
          <DialogDescription>
            {plural(noteIds.length, 'item')} · Sends the selected text, your notes, document names, page numbers and web links. Nothing is written until you confirm.
          </DialogDescription>
        </DialogHeader>

        {done ? (
          <Alert>
            <CircleCheck />
            <AlertTitle>{done.written ? 'Exported' : 'Already exported'}</AlertTitle>
            <AlertDescription>
              <p>{done.written ? `“${done.record.title}” was added to ${destination?.title}.` : `This content was exported to ${destination?.title} before; nothing new was written.`}</p>
              {done.record.page_url && <a className="inline-flex items-center gap-1 underline" href={done.record.page_url} target="_blank" rel="noreferrer noopener">Open in Notion<ExternalLink className="size-3.5" /></a>}
            </AlertDescription>
          </Alert>
        ) : statusError ? <p className="text-sm text-destructive">{statusError}</p>
          : !status ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />Connecting to Notion…</p>
          : !status.configured ? <Setup status={status} />
          : !ready ? <Alert variant="destructive"><CircleAlert /><AlertDescription>{status.error || 'Notion is not connected.'}</AlertDescription></Alert>
          : (
            <FieldGroup className="max-h-[60vh] gap-4 overflow-y-auto">
              {status.account && <p className="text-xs text-muted-foreground">Connected as {status.account}.</p>}
              <Destinations value={destination} onChange={setDestination} />
              <Field>
                <FieldLabel htmlFor="export-title">Page title</FieldLabel>
                <Input id="export-title" value={title} onChange={e => setTitle(e.target.value)} maxLength={200} placeholder={preview?.title ?? 'Chosen from the items'} />
              </Field>
              {preview && (
                <section aria-label="Preview" className="flex flex-col gap-2">
                  <p className="text-sm font-medium">Preview · {plural(preview.block_count, 'block')}</p>
                  <pre className="max-h-64 overflow-auto rounded-lg bg-muted p-3 text-xs leading-5 whitespace-pre-wrap break-words">{preview.markdown}</pre>
                  {preview.warnings.map(w => <p key={w} className="text-xs text-warning">{w}</p>)}
                  {preview.duplicate && (
                    <div className="flex flex-col gap-2 rounded-lg border border-warning/50 p-3 text-sm">
                      <p>This content was already exported to this page{preview.duplicate.page_url && <> (<a className="underline" href={preview.duplicate.page_url} target="_blank" rel="noreferrer noopener">open</a>)</>}.</p>
                      <label className="flex items-center gap-2 text-sm"><Checkbox checked={again} onCheckedChange={v => setAgain(v === true)} />Export a second copy</label>
                    </div>
                  )}
                </section>
              )}
            </FieldGroup>
          )}
        {error && <p className="text-sm text-destructive">{error}</p>}

        <DialogFooter>
          {done ? <Button onClick={() => onOpenChange(false)}>Done</Button> : <>
            <Button variant="outline" disabled={!ready || !!busy} onClick={() => void showPreview()}>
              {busy === 'preview' && <Spinner data-icon="inline-start" />}{preview ? 'Preview again' : 'Preview'}
            </Button>
            <Button disabled={!ready || !preview || !destination || !!busy || (!!preview.duplicate && !again)} onClick={() => void confirm()}>
              {busy === 'export' && <Spinner data-icon="inline-start" />}Export to {destination?.title ?? 'Notion'}
            </Button>
          </>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
