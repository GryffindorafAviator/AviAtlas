import { useCallback, useEffect, useRef, useState } from 'react';
import {
  request, sameScope, streamEvents,
  type AnswerMode, type Conversation, type ConversationDetail, type Message, type Scope, type Selection,
} from '@/api';

const json = (body: unknown): RequestInit => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Conversations, newest first; only those in `scope` when one is given. `null` until loaded. */
export function useConversationList(scope?: Scope) {
  const [conversations, setConversations] = useState<Conversation[] | null>(null), [error, setError] = useState('');
  const scopeKey = JSON.stringify(scope ?? null);
  const reload = useCallback(async () => {
    try {
      const { items } = await request<{ items: Conversation[] }>('/conversations');
      const shown = scope ? items.filter(c => sameScope(c, scope)) : items;
      setConversations(shown); setError('');
      return shown;
    } catch {
      setError('Couldn’t load conversations.');
      return null;
    }
  }, [scopeKey]);
  async function rename(id: string, title: string) {
    const updated = await request<Conversation>(`/conversations/${id}`, { method: 'PATCH', ...json({ title }) });
    setConversations(list => list?.map(c => c.conversation_id === id ? updated : c) ?? list);
    return updated;
  }
  async function remove(id: string) {
    await request(`/conversations/${id}`, { method: 'DELETE' });
    setConversations(list => list?.filter(c => c.conversation_id !== id) ?? list);
  }
  const add = (c: Conversation) => setConversations(list => [c, ...(list ?? []).filter(x => x.conversation_id !== c.conversation_id)]);
  return { conversations, error, reload, rename, remove, add };
}

export type AskInput = { question: string; mode: AnswerMode; selection?: Selection | null; scope: Scope };

/**
 * One conversation's messages and the streaming of new answers. `open(null)` starts a new conversation,
 * created on the first question. Stale loads and unmounted updates are ignored.
 */
export function useChat({ onCreated, onSettled }: { onCreated?: (c: Conversation) => void; onSettled?: () => void } = {}) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]), [loading, setLoading] = useState(false);
  const [asking, setAsking] = useState(false), [error, setError] = useState('');
  const alive = useRef(true), abort = useRef<AbortController | null>(null), loadToken = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; abort.current?.abort(); }; }, []);

  async function open(id: string | null) {
    const token = ++loadToken.current;
    setConversationId(id); setMessages([]); setError('');
    if (!id) { setLoading(false); return; }
    setLoading(true);
    try {
      const detail = await request<ConversationDetail>(`/conversations/${id}`);
      if (alive.current && token === loadToken.current) setMessages(detail.messages);
    } catch (e) { if (alive.current && token === loadToken.current) setError((e as Error).message); }
    finally { if (alive.current && token === loadToken.current) setLoading(false); }
  }

  const patch = (id: string, change: (m: Message) => Message) =>
    setMessages(list => list.map(m => m.message_id === id ? change(m) : m));

  /** Streams an answer; resolves true once the question was accepted (so the composer can clear). */
  async function ask({ question, mode, selection, scope }: AskInput, onAccepted?: () => void) {
    const text = question.trim();
    if (!text || asking) return;
    setAsking(true); setError('');
    let assistantId: string | null = null;
    const controller = new AbortController();
    abort.current = controller;
    try {
      let id = conversationId;
      if (!id) {
        const created = await request<Conversation>('/conversations', { method: 'POST', ...json(scope) });
        id = created.conversation_id;
        loadToken.current++;
        if (alive.current) { setConversationId(id); onCreated?.(created); }
      }
      await streamEvents(`/conversations/${id}/messages`, { question: text, mode, top_k: 5, ...(selection ? { selection } : {}) }, (name, data) => {
        if (!alive.current) return;
        if (name === 'started') {
          assistantId = data.assistant.message_id;
          setMessages(list => [...list, data.user, data.assistant]);
          onAccepted?.();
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
      if (alive.current) { setAsking(false); onSettled?.(); }
    }
  }
  const stop = () => abort.current?.abort();
  return { conversationId, messages, loading, asking, error, setError, open, ask, stop };
}
