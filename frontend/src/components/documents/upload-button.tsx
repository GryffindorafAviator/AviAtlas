import { useRef, useState } from 'react';
import type React from 'react';
import { Upload } from 'lucide-react';
import { toast } from 'sonner';
import { isSupportedFile, request, UPLOAD_ACCEPT } from '@/api';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

/** Picks one file, checks its type, and uploads it (processing starts automatically). */
export function UploadButton({ collectionId, onUploaded, variant = 'default', children = 'Upload document' }: {
  collectionId?: string; onUploaded?: () => void; variant?: React.ComponentProps<typeof Button>['variant']; children?: React.ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  async function upload(file?: File) {
    if (!file) return;
    if (!isSupportedFile(file.name)) {
      toast.error('This file type isn’t supported', { description: 'Upload a PDF, DOCX, Markdown (.md), or plain text (.txt) file.' });
      return;
    }
    setUploading(true);
    try {
      const body = new FormData(); body.append('file', file);
      await request(`/documents/upload${collectionId ? `?collection_id=${collectionId}` : ''}`, { method: 'POST', body });
      toast.success(`Uploaded ${file.name}`, { description: 'Processing has started. You can open it while it’s indexed.' });
      onUploaded?.();
    } catch (e) {
      toast.error(`Couldn’t upload ${file.name}`, { description: (e as Error).message });
    } finally {
      setUploading(false);
      if (input.current) input.current.value = '';
    }
  }
  return <>
    <Button variant={variant} disabled={uploading} onClick={() => input.current?.click()}>
      {uploading ? <Spinner data-icon="inline-start" /> : <Upload data-icon="inline-start" />}
      {uploading ? 'Uploading…' : children}
    </Button>
    <input ref={input} type="file" className="sr-only" tabIndex={-1} aria-label="Choose a file to upload" accept={UPLOAD_ACCEPT} onChange={e => void upload(e.target.files?.[0])} />
  </>;
}
