import React, { useEffect, useRef, useState } from 'react';
import { plural } from '@/lib/format';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ScoreBadges } from './ScoreBadges';
import { useShowScores } from '@/lib/preferences';
import { LocalChecks, VerificationPanel } from './Verification';
import {
  request, sameScope, sourcePage, splitSegments, streamEvents,
  type AnswerMode, type Conversation, type ConversationDetail, type Message, type Scope, type Segment, type Selection, type Source,
} from './api';

type Props = {
  scope: Scope;
  title: string;
  subtitle: string;
  status?: React.ReactNode;
  disabledNotice?: string;
  placeholder: string;
  suggestions: string[];
  fallbackName?: string;
  selection?: Selection | null;
  onClearSelection?: () => void;
  onOpenSource: (source: Source, page?: number) => void;
  canOpen?: boolean;
  initialQuestion?: string;
  /** Open this conversation instead of the latest one in scope, when it exists. */
  initialConversationId?: string;
  /** Send `initialQuestion` once, in a new conversation, as soon as the conversation list loads. */
  autoAsk?: boolean;
};

const segmentLabels: Record<string, string> = { model: 'From the model · not from your documents, verify independently', unlabeled: 'Source not labelled' };
const markdown = (text: string) => <Markdown remarkPlugins={[remarkGfm]} components={{ img: ({ alt }) => <span>{alt || 'image'}</span> }}>{text}</Markdown>;

function segmentsOf(m: Message): Segment[] {
  if (m.status === 'streaming') return splitSegments(m.content, m.mode ?? 'grounded');
  if (m.segments?.length) return m.segments;
  return m.content ? splitSegments(m.content, m.mode ?? 'grounded') : [];
}

function AnswerBody({ message }: { message: Message }) {
  return <div className="answer">
    {segmentsOf(message).map((s, i) => s.source_type === 'library'
      ? <div key={i}>{markdown(s.text)}</div>
      : <section key={i} className={`segment segment-${s.source_type}`}><div className="segment-label">{segmentLabels[s.source_type]}</div>{markdown(s.text)}</section>)}
    {!!message.invalid_citations?.length && <p className="notice citation-warning">The answer cites sources that do not exist: {message.invalid_citations.map(n => `[${n}]`).join(' ')}</p>}
  </div>;
}

function AssistantMessage({ message: m, question, fallbackName, canOpen, onOpenSource, conversationId }: { message: Message; question?: Message; fallbackName?: string; canOpen: boolean; onOpenSource: Props['onOpenSource']; conversationId: string | null }) {
  const sources = m.sources ?? [], showScores = useShowScores();
  const rewritten = m.search_query && question && !m.search_query.startsWith(question.content);
  return <>
    <div className="answer-label">AviAtlas{m.mode === 'open' ? ' · model knowledge allowed' : ''}</div>
    {rewritten && <p className="search-query">Searched: {m.search_query}</p>}
    {m.status === 'streaming' && !m.content && <p className="thinking">{m.search_query ? 'Writing the answer…' : 'Searching documents…'}</p>}
    <AnswerBody message={m}/>
    {m.status !== 'streaming' && <LocalChecks checks={m.checks ?? []}/>}
    {m.status === 'stopped' && <p className="notice">Stopped.</p>}
    {m.status === 'failed' && <p className="error">Answer failed: {m.error || 'Try again.'}</p>}
    {!!m.skipped_document_ids?.length && <p className="notice">Skipped {plural(m.skipped_document_ids.length, 'document')} still processing.</p>}
    {!!m.removed_source_count && <p className="notice">{plural(m.removed_source_count, 'source')} came from deleted documents.</p>}
    {!!sources.length && <div className="sources"><div className="eyebrow">Sources · {sources.length}</div>{sources.map((s, index) => {
      const p = sourcePage(s);
      return <details className="panel-inset" key={`${s.chunk_id}-${index}`}><summary><span className="source-number">{s.citation ?? index + 1}</span><span className="source-name">{s.document_name || fallbackName || 'Document'}</span><span>{p ? `p. ${p}` : 'No page'}</span></summary>{s.section_title && <p className="source-section">§ {s.section_title}</p>}<p>{s.content}</p>{showScores && <ScoreBadges source={s}/>}{p ? <button className="btn text-button" disabled={!canOpen} onClick={() => onOpenSource(s, p)}>Open page {p}</button> : !!s.block_ids?.length && <button className="btn text-button" disabled={!canOpen} onClick={() => onOpenSource(s)}>Show in document</button>}</details>;
    })}</div>}
    {conversationId && ['complete', 'stopped'].includes(m.status) && !!m.content && !!sources.length && <VerificationPanel key={m.message_id} conversationId={conversationId} message={m} onOpenSource={onOpenSource} canOpen={canOpen}/>}
  </>;
}

export function Assistant({ scope, title, subtitle, status, disabledNotice, placeholder, suggestions, fallbackName, selection, onClearSelection, onOpenSource, canOpen = true, initialQuestion = '', initialConversationId, autoAsk = false }: Props) {
  const [question, setQuestion] = useState(initialQuestion), [mode, setMode] = useState<AnswerMode>('grounded');
  const [conversations, setConversations] = useState<Conversation[]>([]), [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]), [loadingHistory, setLoadingHistory] = useState(false);
  const [asking, setAsking] = useState(false), [error, setError] = useState('');
  const bottom = useRef<HTMLDivElement>(null), alive = useRef(true), abort = useRef<AbortController | null>(null), loadToken = useRef(0), autoAsked = useRef(false);
  const disabled = !!disabledNotice, scopeKey = JSON.stringify(scope);

  useEffect(() => { alive.current = true; return () => { alive.current = false; abort.current?.abort(); }; }, []);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [messages, asking]);

  async function listConversations() {
    const { items } = await request<{ items: Conversation[] }>('/conversations');
    return items.filter(c => sameScope(c, scope));
  }
  async function open(id: string | null) {
    const token = ++loadToken.current;
    setActiveId(id); setMessages([]); setError('');
    if (!id) return;
    setLoadingHistory(true);
    try {
      const detail = await request<ConversationDetail>(`/conversations/${id}`);
      if (alive.current && token === loadToken.current) setMessages(detail.messages);
    } catch (e) { if (alive.current && token === loadToken.current) setError((e as Error).message); }
    finally { if (alive.current && token === loadToken.current) setLoadingHistory(false); }
  }
  useEffect(() => {
    listConversations().then(items => {
      if (!alive.current) return;
      setConversations(items);
      if (autoAsk && initialQuestion.trim()) {
        void open(null);
        // The ref survives StrictMode's effect replay, so the question is sent once.
        if (!autoAsked.current) { autoAsked.current = true; void ask(); }
        return;
      }
      const preferred = items.find(c => c.conversation_id === initialConversationId) ?? items[0];
      void open(preferred?.conversation_id ?? null);
    }).catch(() => { if (alive.current) setError('Couldn’t load conversations.'); });
  }, [scopeKey]);

  const patch = (id: string, change: (m: Message) => Message) =>
    setMessages(list => list.map(m => m.message_id === id ? change(m) : m));

  async function ask() {
    if (!question.trim() || asking || disabled) return;
    const text = question.trim(), quoted = selection ?? undefined;
    setAsking(true); setError('');
    let assistantId: string | null = null;
    const controller = new AbortController();
    abort.current = controller;
    try {
      let id = activeId;
      if (!id) {
        const created = await request<Conversation>('/conversations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(scope) });
        id = created.conversation_id;
        loadToken.current++;
        if (alive.current) { setConversations(list => [created, ...list]); setActiveId(id); }
      }
      await streamEvents(`/conversations/${id}/messages`, { question: text, mode, top_k: 5, ...(quoted ? { selection: quoted } : {}) }, (name, data) => {
        if (!alive.current) return;
        if (name === 'started') {
          assistantId = data.assistant.message_id;
          setMessages(list => [...list, data.user, data.assistant]);
          setQuestion('');
          if (quoted) onClearSelection?.();
        } else if (assistantId && name === 'retrieval') {
          patch(assistantId, m => ({ ...m, search_query: data.search_query, sources: data.sources, skipped_document_ids: data.skipped_document_ids }));
        } else if (assistantId && name === 'delta') {
          patch(assistantId, m => ({ ...m, content: m.content + data.text }));
        } else if (assistantId && (name === 'done' || name === 'error')) {
          if (data.message) patch(assistantId, () => data.message);
          if (name === 'error') setError(data.detail);
        }
      }, controller.signal);
    } catch (e) {
      if (!alive.current) return;
      if ((e as Error).name === 'AbortError') { if (assistantId) patch(assistantId, m => ({ ...m, status: 'stopped' })); }
      else setError((e as Error).message);
    } finally {
      abort.current = null;
      if (alive.current) {
        setAsking(false);
        listConversations().then(items => { if (alive.current) setConversations(items); }).catch(() => undefined);
      }
    }
  }

  async function remove() {
    if (!activeId || !window.confirm('Delete this conversation? This can’t be undone.')) return;
    try {
      await request(`/conversations/${activeId}`, { method: 'DELETE' });
      const rest = conversations.filter(c => c.conversation_id !== activeId);
      setConversations(rest);
      void open(rest[0]?.conversation_id ?? null);
    } catch (e) { setError((e as Error).message); }
  }

  return <aside className="assistant">
    <div className="assistant-title"><div><h2>{title}</h2><p>{subtitle}</p></div>{status}</div>
    <div className="conversation-bar">
      <label className="sr-only" htmlFor="conversation-select">Conversation</label>
      <select id="conversation-select" value={activeId ?? ''} disabled={asking} onChange={e => void open(e.target.value || null)}>
        {!activeId && <option value="">New conversation</option>}
        {conversations.map(c => <option key={c.conversation_id} value={c.conversation_id}>{c.title || 'Untitled conversation'}</option>)}
      </select>
      <button type="button" className="btn" disabled={asking || !activeId} onClick={() => void open(null)}>New conversation</button>
      <button type="button" className="btn btn-warn" disabled={asking || !activeId} onClick={() => void remove()} aria-label="Delete conversation">Delete</button>
    </div>
    <div className="mode-toggle" role="group" aria-label="Answer mode">
      <button type="button" className={`btn ${mode === 'grounded' ? 'is-active' : ''}`} aria-pressed={mode === 'grounded'} onClick={() => setMode('grounded')}>Documents only</button>
      <button type="button" className={`btn ${mode === 'open' ? 'is-active' : ''}`} aria-pressed={mode === 'open'} onClick={() => setMode('open')}>Allow model knowledge</button>
    </div>
    <div className="conversation" aria-live="polite">
      {loadingHistory && <p className="thinking">Loading conversation…</p>}
      {!messages.length && !asking && !loadingHistory && <div className="welcome"><h3>{scope.document_ids?.length === 1 ? "Ask about what you’re reading" : "Ask across your documents"}</h3><p>Ask about concepts, methods, or details, then follow up.<br/>Answers include their sources so you can check the original.</p><div className="suggestions">{suggestions.map(q => <button className="btn" key={q} disabled={disabled} onClick={() => setQuestion(q)}>{q}</button>)}</div></div>}
      {messages.map((m, i) => m.role === 'user'
        ? <article className="exchange question-turn" key={m.message_id}>
            {m.selection && <blockquote className="quoted panel-inset">{m.selection.text}</blockquote>}
            <div className="question panel-inset">{m.content}</div>
          </article>
        : <article className="exchange" key={m.message_id}>
            <AssistantMessage message={m} question={messages[i - 1]} fallbackName={fallbackName} canOpen={canOpen} onOpenSource={onOpenSource} conversationId={activeId}/>
          </article>)}
      {asking && !messages.some(m => m.status === 'streaming') && <p className="thinking">Searching documents and writing the answer…</p>}<div ref={bottom}/>
    </div>
    <form className="composer" onSubmit={event => { event.preventDefault(); void ask(); }}>
      {disabledNotice && <p className="notice">{disabledNotice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {selection && <div className="selection-chip panel-inset"><div><span className="eyebrow">Selected text{selection.page_number ? ` · p. ${selection.page_number}` : ''}</span><p>{selection.text}</p></div><div className="selection-actions">{!question && <button type="button" className="btn text-button" onClick={() => setQuestion('Explain this passage.')}>Explain this</button>}<button type="button" className="btn text-button" aria-label="Remove selected text" onClick={onClearSelection}>×</button></div></div>}
      <label className="sr-only" htmlFor="question">Question</label>
      <textarea className="input" id="question" value={question} onChange={e => setQuestion(e.target.value)} onKeyDown={event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void ask(); }
      }} placeholder={messages.length ? 'Ask a follow-up…' : placeholder} disabled={asking || disabled} rows={3}/>
      <div className="composer-footer"><span>Enter to send · Shift+Enter for a new line</span>
        {asking
          ? <button className="btn btn-warn" type="button" onClick={() => abort.current?.abort()}>Stop</button>
          : <button className="btn btn-ok primary" type="button" onClick={() => void ask()} disabled={!question.trim() || disabled}>Send</button>}
      </div>
      <p className="fine">{mode === 'open' ? 'Model-supplied content is not from your documents and is labelled separately.' : 'AI answers can be wrong. Check them against the sources.'}</p>
    </form>
  </aside>;
}
