// The conversation with the agent in the sidebar. Each message carries what is
// chosen on the diagram, so "this" is enough; the diagram stays usable beside it.

import { PaperAirplaneIcon, XIcon } from '@primer/octicons-react';
import { Button, IconButton, Textarea } from '@primer/react';
import { useEffect, useRef, useState } from 'react';
import type { ThreadSpot, ViewThread } from '../../core/threads';
import { t } from '../i18n';
import { spotText } from './spots';

/** Typed and not sent: kept while the sidebar shows something else. */
let draft = '';

export function Chat(props: {
  chat: ViewThread | null;
  /** What is chosen on the diagram; no things: nothing is. */
  spot: ThreadSpot;
  onSend: (text: string) => Promise<boolean>;
  onUnchoose: () => void;
  onNew: () => void;
}) {
  const { chat, spot } = props;
  const [text, setText] = useState(draft);
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const messages = chat?.messages.filter((m) => m.text) ?? [];
  const count = messages.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new message is what scrolls
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' }); // Returns a promise in new browsers.
  }, [count]);
  const change = (v: string) => {
    draft = v;
    setText(v);
  };
  const submit = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    if (await props.onSend(text.trim())) change('');
    setBusy(false);
  };
  return (
    <div className="chat">
      <div className="chat-log" role="log" aria-label={t('chat.title')}>
        {messages.map((m, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: messages are only ever added at the end
          <div key={i} className={`talk-message is-${m.by}`}>
            <div className="talk-by">
              {t(m.by === 'agent' ? 'talk.agent' : 'talk.you')}
              {m.by === 'user' && i === count - 1 && (
                <span className="talk-status">
                  {t(m.delivered ? 'talk.delivered' : 'talk.waiting')}
                </span>
              )}
            </div>
            {m.about && m.about.things.length > 0 && (
              <div className="chat-about mono">{spotText(m.about)}</div>
            )}
            <div className="talk-text">{m.text}</div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="chat-write">
        {spot.things.length > 0 && (
          <div className="chat-chosen mono">
            <span>{spotText(spot)}</span>
            <IconButton
              icon={XIcon}
              aria-label={t('chat.unchoose')}
              size="small"
              variant="invisible"
              onClick={props.onUnchoose}
            />
          </div>
        )}
        <Textarea
          block
          rows={2}
          resize="vertical"
          aria-label={t('chat.placeholder')}
          placeholder={t('chat.placeholder')}
          value={text}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            submit();
          }}
        />
        <div className="composer-foot">
          {count > 0 && (
            <Button size="small" variant="invisible" onClick={props.onNew}>
              {t('chat.new')}
            </Button>
          )}
          <span className="spacer" />
          <Button
            size="small"
            variant="primary"
            leadingVisual={PaperAirplaneIcon}
            disabled={busy || !text.trim()}
            onClick={submit}
          >
            {t('talk.submit')}
          </Button>
        </div>
      </div>
    </div>
  );
}
