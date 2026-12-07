import { useState, type ReactNode } from 'react';
import { History } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { themes } from '@/components/layout/theme-menu';
import { InspectorPanel } from '@/components/developer/inspector-panel';
import { LogsPanel } from '@/components/developer/logs-panel';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { PageHeader } from '@/components/shared/page-header';
import { ScopeSelect } from '@/components/shared/scope-select';
import { useTheme, type Theme } from '@/components/theme-provider';
import { Button } from '@/components/ui/button';
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Select, SelectContent, SelectGroup, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useCollections } from '@/hooks/use-collections';
import { useTitle } from '@/hooks/use-title';
import { plural } from '@/lib/format';
import { sourceHref } from '@/lib/nav';
import {
  setPageLayout, setResumeReading, setShowScores, setTextSize, setZoomPreference, usePageLayout, useResumeReading, useShowScores, useTextSize, useZoomPreference,
  type PageLayout, type TextSize, type Zoom,
} from '@/lib/preferences';
import { clearReading, readingHistory } from '@/lib/reading';

/** One setting: label and explanation on the left, the control on the right (stacked when narrow). */
function Setting({ id, label, description, children }: { id?: string; label: string; description: ReactNode; children: ReactNode }) {
  return (
    <Field orientation="vertical" className="gap-3 px-4 py-4 @2xl:flex-row @2xl:items-center @2xl:*:w-auto">
      <FieldContent className="@2xl:flex-1">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <FieldDescription>{description}</FieldDescription>
      </FieldContent>
      <div className="shrink-0">{children}</div>
    </Field>
  );
}

function Group({ title, showTitle = false, children }: { title: string; showTitle?: boolean; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex max-w-3xl flex-col gap-2">
      <h2 className={showTitle ? 'text-sm font-medium text-muted-foreground' : 'sr-only'}>{title}</h2>
      <div className="divide-y rounded-xl bg-muted ring-1 ring-foreground/10">{children}</div>
    </section>
  );
}

function Appearance() {
  const { theme, setTheme } = useTheme();
  const size = useTextSize();
  return (
    <Group title="Appearance">
      <Setting label="Theme" description="System follows your operating system’s light or dark setting.">
        <ToggleGroup type="single" variant="outline" value={theme} onValueChange={v => v && setTheme(v as Theme)} aria-label="Theme">
          {themes.map(t => <ToggleGroupItem key={t.value} value={t.value} className="px-3"><t.icon />{t.label}</ToggleGroupItem>)}
        </ToggleGroup>
      </Setting>
      <Setting label="Text size" description="Scales text and spacing across AviAtlas. PDF pages keep their own zoom.">
        <ToggleGroup type="single" variant="outline" value={size} onValueChange={v => v && setTextSize(v as TextSize)} aria-label="Text size">
          <ToggleGroupItem value="small" className="px-3 text-xs">Small</ToggleGroupItem>
          <ToggleGroupItem value="default" className="px-3">Default</ToggleGroupItem>
          <ToggleGroupItem value="large" className="px-3 text-base">Large</ToggleGroupItem>
        </ToggleGroup>
      </Setting>
    </Group>
  );
}

const zoomValue = (z: Zoom) => 'fit' in z ? `fit-${z.fit}` : String(z.scale);
const zoomFrom = (v: string): Zoom => v.startsWith('fit-') ? { fit: v.slice(4) as 'width' | 'page' } : { scale: Number(v) };

function Reading() {
  const zoom = useZoomPreference(), resume = useResumeReading(), layout = usePageLayout();
  const [count, setCount] = useState(() => readingHistory().length);
  const { ask, dialog } = useConfirm();
  const clear = () => ask({
    title: 'Clear reading history?', description: 'Continue reading on Home and last-read pages in the Library are emptied on this device. Documents are not affected.',
    action: 'Clear history', destructive: true,
    run: async () => { clearReading(); setCount(0); toast.success('Reading history cleared'); },
  });
  return (
    <Group title="Reading">
      <Setting label="Page layout" description="Scroll through all pages, or show one page at a time. You can also switch in the Reader.">
        <ToggleGroup type="single" variant="outline" value={layout} onValueChange={v => v && setPageLayout(v as PageLayout)} aria-label="Page layout">
          <ToggleGroupItem value="continuous" className="px-3">Continuous</ToggleGroupItem>
          <ToggleGroupItem value="single" className="px-3">Single page</ToggleGroupItem>
        </ToggleGroup>
      </Setting>
      <Setting id="pdf-zoom" label="PDF zoom" description="How PDFs open. Changing the zoom in the Reader updates this too.">
        <Select value={zoomValue(zoom)} onValueChange={v => setZoomPreference(zoomFrom(v))}>
          <SelectTrigger id="pdf-zoom" className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectGroup><SelectItem value="fit-width">Fit width</SelectItem><SelectItem value="fit-page">Fit page</SelectItem></SelectGroup>
            <SelectSeparator />
            <SelectGroup>{[0.75, 1, 1.25, 1.5, 2].map(s => <SelectItem key={s} value={String(s)}>{s * 100}%</SelectItem>)}</SelectGroup>
          </SelectContent>
        </Select>
      </Setting>
      <Setting id="resume" label="Reopen where I left off" description="A PDF opened without a specific page returns to the last page you read on this device.">
        <Switch id="resume" checked={resume} onCheckedChange={setResumeReading} />
      </Setting>
      <Setting label="Reading history" description={count ? `${plural(count, 'document')} remembered on this device for Continue reading.` : 'Nothing remembered on this device yet.'}>
        <Button variant="outline" disabled={!count} onClick={clear}><History data-icon="inline-start" />Clear history</Button>
      </Setting>
      {dialog}
    </Group>
  );
}

function DeveloperTools({ tool, onTool }: { tool: string; onTool: (tool: string) => void }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const collectionId = params.get('collection') ?? '';
  const { collections } = useCollections();
  const scores = useShowScores();
  const active = collections.find(c => c.collection_id === collectionId);
  const open = (source: Parameters<typeof sourceHref>[0], page?: number) => { const href = sourceHref(source, page); if (href) navigate(href); };
  return (
    <div className="flex flex-col gap-6">
      <Group title="Diagnostics" showTitle>
        <Setting id="show-scores" label="Show retrieval scores" description="Adds semantic, keyword, and fused scores to Discover results and answer sources. Scores from different methods aren’t comparable.">
          <Switch id="show-scores" checked={scores} onCheckedChange={setShowScores} />
        </Setting>
      </Group>
      <Tabs value={tool} onValueChange={onTool} className="gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList aria-label="Developer tools">
            <TabsTrigger value="inspector">Retrieval inspector</TabsTrigger>
            <TabsTrigger value="logs">Q&A logs</TabsTrigger>
          </TabsList>
          {tool === 'inspector' && <ScopeSelect collections={collections} value={collectionId}
            onChange={id => { const next = new URLSearchParams(params); if (id) next.set('collection', id); else next.delete('collection'); setParams(next); }} />}
        </div>
        <TabsContent value="inspector" className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">Runs one query and shows each retrieval stage: candidates from semantic and keyword search, their fusion, and timings.</p>
          <InspectorPanel key={collectionId} scope={collectionId ? { collection_id: collectionId } : {}} scopeName={active ? `“${active.name}”` : 'your library'} onOpen={open} />
        </TabsContent>
        <TabsContent value="logs"><LogsPanel onOpen={open} /></TabsContent>
      </Tabs>
    </div>
  );
}

const SECTIONS = ['appearance', 'reading', 'developer'] as const;
type Section = typeof SECTIONS[number];

/**
 * Preferences kept in this browser, plus developer tools. Model, retrieval, and storage settings are not shown:
 * the backend exposes no configuration endpoint, and a setting that doesn't take effect would mislead.
 */
export function SettingsPage() {
  useTitle('Settings');
  const [params, setParams] = useSearchParams();
  const section: Section = SECTIONS.includes(params.get('section') as Section) ? params.get('section') as Section : 'appearance';
  const tool = params.get('tool') === 'logs' ? 'logs' : 'inspector';
  return (
    <div className="flex flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Settings" description="Preferences are saved in this browser." />
      <Tabs value={section} onValueChange={v => setParams(v === 'appearance' ? {} : { section: v })} className="gap-6">
        <TabsList aria-label="Settings sections">
          <TabsTrigger value="appearance">Appearance</TabsTrigger>
          <TabsTrigger value="reading">Reading</TabsTrigger>
          <TabsTrigger value="developer">Developer tools</TabsTrigger>
        </TabsList>
        <TabsContent value="appearance"><Appearance /></TabsContent>
        <TabsContent value="reading"><Reading /></TabsContent>
        <TabsContent value="developer"><DeveloperTools tool={tool} onTool={t => setParams({ section: 'developer', ...(t === 'logs' ? { tool: t } : {}) })} /></TabsContent>
      </Tabs>
    </div>
  );
}
