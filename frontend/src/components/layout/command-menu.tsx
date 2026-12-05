import { useEffect, useState } from 'react';
import { FileText, MessagesSquare, Monitor, Moon, Settings, Sun, Telescope } from 'lucide-react';
import { useTheme } from '@/components/theme-provider';
import { useNavigate } from 'react-router';
import { formatNames, request, type Doc } from '@/api';
import {
  Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator,
} from '@/components/ui/command';
import { primaryNav, readerHref } from '@/lib/nav';

/** How many recent documents the palette lists. The API has no metadata search, so this is a recency window. */
const RECENT_LIMIT = 50;

export function CommandMenu({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const { setTheme } = useTheme();
  const [query, setQuery] = useState('');
  const [docs, setDocs] = useState<Doc[] | null>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        onOpenChange(!open);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) { setQuery(''); return; }
    let active = true;
    request<{ items: Doc[] }>(`/documents?limit=${RECENT_LIMIT}&offset=0`)
      .then(data => { if (active) setDocs(data.items); })
      .catch(() => { if (active) setDocs([]); });
    return () => { active = false; };
  }, [open]);

  function go(to: string) { onOpenChange(false); navigate(to); }
  const text = query.trim();

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search AviAtlas" description="Go to a page or document, or search document content.">
      <Command>
        <CommandInput placeholder="Type a page, document, or question…" value={query} onValueChange={setQuery} />
        <CommandList>
          <CommandEmpty>No matching pages or recent documents.</CommandEmpty>
          {text && (
            <CommandGroup heading="Search">
              <CommandItem value={`search-content ${text}`} onSelect={() => go(`/discover?q=${encodeURIComponent(text)}`)}>
                <Telescope />
                <span className="truncate">Search document content for “{text}”</span>
              </CommandItem>
              <CommandItem value={`ask-assistant ${text}`} onSelect={() => go(`/assistant?q=${encodeURIComponent(text)}&send=1`)}>
                <MessagesSquare />
                <span className="truncate">Ask the assistant “{text}”</span>
              </CommandItem>
            </CommandGroup>
          )}
          <CommandGroup heading="Pages">
            {primaryNav.map(item => (
              <CommandItem key={item.to} value={`page ${item.title}`} onSelect={() => go(item.to)}>
                <item.icon />
                {item.title}
              </CommandItem>
            ))}
            <CommandItem value="page Settings" onSelect={() => go('/settings')}><Settings />Settings</CommandItem>
          </CommandGroup>
          {!!docs?.length && (
            <CommandGroup heading="Recent documents">
              {docs.map(doc => (
                <CommandItem key={doc.document_id} value={`doc ${doc.document_id} ${doc.title ?? ''} ${doc.filename}`} onSelect={() => go(readerHref(doc.document_id))}>
                  <FileText />
                  <span className="truncate">{doc.title || doc.filename}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{formatNames[doc.source_format ?? 'pdf']}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          <CommandSeparator />
          <CommandGroup heading="Theme">
            <CommandItem value="theme light arctic ivory" onSelect={() => { setTheme('light'); onOpenChange(false); }}><Sun />Arctic Ivory (light)</CommandItem>
            <CommandItem value="theme dark deep space" onSelect={() => { setTheme('dark'); onOpenChange(false); }}><Moon />Deep Space (dark)</CommandItem>
            <CommandItem value="theme system" onSelect={() => { setTheme('system'); onOpenChange(false); }}><Monitor />Match system</CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
