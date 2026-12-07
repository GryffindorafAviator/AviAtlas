import { useTheme, type Theme } from '@/components/theme-provider';
import { useNavigate, useSearchParams } from 'react-router';
import { InspectorPanel } from '@/InspectorPanel';
import { LogsPanel } from '@/LogsPanel';
import { themes } from '@/components/layout/theme-menu';
import { PageHeader } from '@/components/shared/page-header';
import { ScopeSelect } from '@/components/shared/scope-select';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useCollections } from '@/hooks/use-collections';
import { sourceHref } from '@/lib/nav';
import { setShowScores, useShowScores } from '@/lib/preferences';

function Appearance() {
  const { theme, setTheme } = useTheme();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Theme</CardTitle>
        <CardDescription>System follows your operating system’s light or dark setting.</CardDescription>
      </CardHeader>
      <CardContent>
        <ToggleGroup type="single" variant="outline" value={theme} onValueChange={v => v && setTheme(v as Theme)} aria-label="Theme">
          {themes.map(t => <ToggleGroupItem key={t.value} value={t.value} className="px-3"><t.icon />{t.label}</ToggleGroupItem>)}
        </ToggleGroup>
      </CardContent>
    </Card>
  );
}

function ScoreSetting() {
  const on = useShowScores();
  return (
    <Field orientation="horizontal" className="max-w-2xl rounded-xl bg-muted p-4 ring-1 ring-foreground/10">
      <FieldContent>
        <FieldLabel htmlFor="show-scores">Show retrieval scores</FieldLabel>
        <FieldDescription>Adds semantic, keyword, and fused scores to Discover results and answer sources. Scores from different methods aren’t comparable.</FieldDescription>
      </FieldContent>
      <Switch id="show-scores" checked={on} onCheckedChange={setShowScores} />
    </Field>
  );
}

function DeveloperTools({ tool, onTool }: { tool: string; onTool: (tool: string) => void }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const collectionId = params.get('collection') ?? '';
  const { collections } = useCollections();
  const active = collections.find(c => c.collection_id === collectionId);
  const open = (source: Parameters<typeof sourceHref>[0], page?: number) => { const href = sourceHref(source, page); if (href) navigate(href); };
  return (
    <div className="flex flex-col gap-6">
    <ScoreSetting />
    <Tabs value={tool} onValueChange={onTool} className="gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList aria-label="Developer tools">
          <TabsTrigger value="inspector">Retrieval inspector</TabsTrigger>
          <TabsTrigger value="logs">Q&A logs</TabsTrigger>
        </TabsList>
        {tool === 'inspector' && <ScopeSelect collections={collections} value={collectionId}
          onChange={id => { const next = new URLSearchParams(params); if (id) next.set('collection', id); else next.delete('collection'); setParams(next); }} />}
      </div>
      <TabsContent value="inspector">
        <p className="mb-2 text-sm text-muted-foreground">Runs one query and shows each retrieval stage: candidates from semantic and keyword search, their fusion, and timings.</p>
        <InspectorPanel key={collectionId} scope={collectionId ? { collection_id: collectionId } : {}} scopeName={active ? `“${active.name}”` : 'your library'} onOpen={open} />
      </TabsContent>
      <TabsContent value="logs"><LogsPanel onOpen={open} /></TabsContent>
    </Tabs>
    </div>
  );
}

export function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const section = params.get('section') === 'developer' ? 'developer' : 'appearance';
  const tool = params.get('tool') === 'logs' ? 'logs' : 'inspector';
  const go = (next: Record<string, string>) => setParams(next);
  return (
    <div className="flex flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Settings" />
      <Tabs value={section} onValueChange={v => go(v === 'developer' ? { section: v } : {})} className="gap-6">
        <TabsList aria-label="Settings sections">
          <TabsTrigger value="appearance">Appearance</TabsTrigger>
          <TabsTrigger value="developer">Developer tools</TabsTrigger>
        </TabsList>
        <TabsContent value="appearance" className="max-w-2xl"><Appearance /></TabsContent>
        <TabsContent value="developer"><DeveloperTools tool={tool} onTool={t => go({ section: 'developer', ...(t === 'logs' ? { tool: t } : {}) })} /></TabsContent>
      </Tabs>
    </div>
  );
}
