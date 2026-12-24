// The card where a comment is written and answered, and the list of all of
// them in the sidebar.

import {
  CheckIcon,
  CommentDiscussionIcon,
  CommentIcon,
  FileDiffIcon,
  PaperAirplaneIcon,
  PlusIcon,
} from '@primer/octicons-react';
import { AnchoredOverlay, Button, Checkbox, Flash, Label, Textarea } from '@primer/react';
import { type RefObject, useRef, useState } from 'react';
import type { ThreadSpot, ViewThread } from '../../core/threads';
import { t } from '../i18n';
import { answered, spotText } from './spots';

export interface ThreadActions {
  /** Each resolves to true when the server took it. */
  create(spot: ThreadSpot, text: string, send: boolean): Promise<boolean>;
  reply(id: number, text: string, send: boolean): Promise<boolean>;
  /** Sends a message in the chat about what is chosen. */
  chat(spot: ThreadSpot): (text: string) => Promise<boolean>;
  resolve(id: number): Promise<boolean>;
  apply(id: number): Promise<boolean>;
  clear(): Promise<boolean>;
}

/** Without the indentation that all lines share: the card is narrow. */
function dedent(lines: string[]): string[] {
  const indents = lines.filter((s) => s.trim()).map((s) => s.length - s.trimStart().length);
  return lines.map((s) => s.slice(Math.min(...indents)));
}

/** Text typed and not sent, by place: closing the card by a stray click keeps it. */
const drafts = new Map<string, string>();

function Composer(props: {
  draftKey: string;
  placeholder: string;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  onSend: (text: string, send: boolean) => Promise<boolean>;
}) {
  const [text, setText] = useState(drafts.get(props.draftKey) ?? '');
  const [send, setSend] = useState(true);
  const [busy, setBusy] = useState(false);
  const change = (v: string) => {
    setText(v);
    if (v) drafts.set(props.draftKey, v);
    else drafts.delete(props.draftKey);
  };
  const submit = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    // Forgotten first: when it is taken, the card may be gone before this goes on.
    drafts.delete(props.draftKey);
    if (await props.onSend(text.trim(), send)) setText('');
    else drafts.set(props.draftKey, text);
    setBusy(false);
  };
  return (
    <div className="composer">
      <Textarea
        block
        rows={2}
        resize="vertical"
        ref={props.inputRef}
        aria-label={props.placeholder}
        placeholder={props.placeholder}
        value={text}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="composer-foot">
        <label className="check">
          <Checkbox checked={send} onChange={(e) => setSend(e.target.checked)} />
          {t('talk.send')}
        </label>
        <span className="spacer" />
        <Button
          size="small"
          variant="primary"
          leadingVisual={send ? PaperAirplaneIcon : undefined}
          disabled={busy || !text.trim()}
          onClick={submit}
        >
          {t(send ? 'talk.submit' : 'talk.keep')}
        </Button>
      </div>
    </div>
  );
}

function ThreadBody(props: {
  x: ViewThread;
  act: ThreadActions;
  /** The user closed it here. */
  onClosed: () => void;
}) {
  const { x, act } = props;
  const close = async (done: Promise<boolean>) => {
    if (await done) props.onClosed();
  };
  const [replying, setReplying] = useState(drafts.has(`#${x.id}`));
  const input = useRef<HTMLTextAreaElement>(null);
  const canReply = !x.chat && (!x.closed || x.closed === 'resolved');
  const diff = dedent((x.diff ?? []).map((d) => d.text));
  return (
    <section className="talk-thread" data-thread={x.id}>
      <div className="talk-spot">
        {x.ops ? <FileDiffIcon size={14} /> : <CommentIcon size={14} />}
        <span className="mono">{x.chat ? t('chat.title') : spotText(x.spot)}</span>
        <span className="hint">#{x.id}</span>
        {x.closed && <Label>{t(`talk.${x.closed}`)}</Label>}
      </div>
      {x.diff && (
        <pre className="talk-diff">
          {x.diff.map((d, i) => (
            <div key={`${d.sign}${d.line}`} className={d.sign === '+' ? 'is-add' : 'is-del'}>
              {d.sign} {diff[i]}
            </div>
          ))}
        </pre>
      )}
      {x.blocked && (
        <Flash variant="warning" className="note">
          {t('suggest.blocked', {
            message:
              x.blocked.code === 'impossible'
                ? t(`diag.${x.blocked.params.why}`, x.blocked.params)
                : x.blocked.message,
          })}
        </Flash>
      )}
      {x.messages
        .filter((m) => m.text)
        .map((m, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: messages are only ever added at the end
          <div key={i} className={`talk-message is-${m.by}`}>
            <div className="talk-by">
              {t(m.by === 'agent' ? 'talk.agent' : 'talk.you')}
              {m.by === 'user' && (
                <span className="talk-status">
                  {t(!m.send ? 'talk.kept' : m.delivered ? 'talk.delivered' : 'talk.waiting')}
                </span>
              )}
            </div>
            <div className="talk-text">{m.text}</div>
          </div>
        ))}
      <div className="actions">
        {!x.closed && x.ops && (
          <Button
            size="small"
            variant="primary"
            disabled={x.blocked !== null}
            onClick={() => close(act.apply(x.id))}
          >
            {t('suggest.apply')}
          </Button>
        )}
        {canReply && !replying && (
          <Button
            size="small"
            onClick={() => {
              setReplying(true);
              setTimeout(() => input.current?.focus());
            }}
          >
            {t('talk.replyButton')}
          </Button>
        )}
        {!x.closed && (
          <Button
            size="small"
            leadingVisual={x.ops ? undefined : CheckIcon}
            onClick={() => close(act.resolve(x.id))}
          >
            {t(x.ops ? 'suggest.discard' : 'talk.resolve')}
          </Button>
        )}
      </div>
      {canReply && replying && (
        <Composer
          draftKey={`#${x.id}`}
          inputRef={input}
          placeholder={t('talk.replyButton')}
          onSend={(text, send) => act.reply(x.id, text, send)}
        />
      )}
    </section>
  );
}

/** Some threads, or a new comment on a place. */
export function TalkCard(props: {
  /** Where it opens: beside a pin, a button, the point clicked or the area drawn. */
  at: DOMRect;
  /** What it was opened from, which gets the focus back. */
  from: HTMLElement | null;
  spot: ThreadSpot;
  threads: ViewThread[];
  /** Opened to write a new comment, not to read. */
  compose: boolean;
  act: ThreadActions;
  onClose: () => void;
}) {
  const [composing, setComposing] = useState(props.compose || props.threads.length === 0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // A pin goes when the agent closes its thread, and the card would jump to the
  // corner of the window: it is placed at an empty box where the pin was.
  const anchor = useRef(props.from);
  const place = useRef<HTMLDivElement>(null);
  const { left, top, width, height } = props.at;
  return (
    <>
      <div ref={place} className="talk-place" style={{ left, top, width, height }} />
      <AnchoredOverlay
        open
        renderAnchor={null}
        anchorRef={place}
        onClose={props.onClose}
        side="outside-right"
        align="start"
        width="medium"
        focusZoneSettings={{ disabled: true }}
        focusTrapSettings={{ initialFocusRef: composing ? input : box }}
        overlayProps={{
          role: 'dialog',
          'aria-label': t('talk.title'),
          className: 'talk-overlay',
          returnFocusRef: anchor,
          ignoreClickRefs: [anchor],
        }}
      >
        <div ref={box} className="talk" tabIndex={-1}>
          {props.threads.map((x) => (
            <ThreadBody
              key={x.id}
              x={x}
              act={props.act}
              onClosed={() => {
                // Nothing left to do here: the others are closed, and nothing is being written.
                if (!composing && props.threads.every((y) => y.id === x.id || y.closed))
                  props.onClose();
              }}
            />
          ))}
          {composing ? (
            <section className="talk-thread">
              <div className="talk-spot">
                <CommentIcon size={14} />
                <span className="mono">{spotText(props.spot)}</span>
              </div>
              <Composer
                draftKey={JSON.stringify(props.spot)}
                placeholder={t('talk.placeholder')}
                inputRef={input}
                onSend={(text, send) => props.act.create(props.spot, text, send)}
              />
            </section>
          ) : (
            <Button
              size="small"
              variant="invisible"
              className="talk-new"
              leadingVisual={PlusIcon}
              onClick={() => {
                setComposing(true);
                setTimeout(() => input.current?.focus());
              }}
            >
              {t('talk.new')}
            </Button>
          )}
        </div>
      </AnchoredOverlay>
    </>
  );
}

/** Every thread, in the sidebar when nothing is chosen. */
export function ThreadList(props: {
  threads: ViewThread[];
  act: ThreadActions;
  onOpen: (anchor: HTMLElement, x: ViewThread) => void;
  onNew: (anchor: HTMLElement) => void;
}) {
  const open = props.threads.filter((x) => !x.closed && !x.chat);
  const closed = props.threads.filter((x) => x.closed).reverse();
  const item = (x: ViewThread) => {
    // The last word; a suggestion without one is known by the first line it writes.
    const lines = (x.diff ?? []).filter((d) => d.text.trim());
    const said = x.messages.findLast((m) => m.text)?.text;
    const sql = (lines.find((d) => d.sign === '+') ?? lines[0])?.text.trim();
    return (
      <li key={x.id}>
        <button
          type="button"
          className={`talk-row${!x.closed && answered(x) ? ' is-answered' : ''}`}
          onClick={(e) => props.onOpen(e.currentTarget, x)}
        >
          {x.ops ? (
            <FileDiffIcon size={14} className="talk-row-icon" />
          ) : (
            <CommentIcon size={14} className="talk-row-icon" />
          )}
          <span className="talk-row-main">
            <span className="talk-row-spot mono">
              {x.chat ? t('chat.title') : spotText(x.spot)}
            </span>
            <span className={`talk-row-text${said ? '' : ' mono'}`}>{said ?? sql}</span>
          </span>
          {x.closed ? (
            <span className="hint">{t(`talk.${x.closed}`)}</span>
          ) : (
            answered(x) && <span className="talk-row-new">{t('talk.answered')}</span>
          )}
        </button>
      </li>
    );
  };
  return (
    <section className="section" data-section="talk">
      <h3 className="section-title">
        <CommentDiscussionIcon size={14} />
        {t('talk.title')}
      </h3>
      {open.length > 0 && <ul className="talk-list">{open.map(item)}</ul>}
      <Button
        size="small"
        variant="invisible"
        leadingVisual={PlusIcon}
        className="add-link"
        onClick={(e) => props.onNew(e.currentTarget)}
      >
        {t('talk.newWhole')}
      </Button>
      {closed.length > 0 && (
        <details className="talk-closed">
          <summary>{t('talk.closedCount', { n: closed.length })}</summary>
          <ul className="talk-list">{closed.map(item)}</ul>
          <Button size="small" onClick={() => props.act.clear()}>
            {t('talk.clear')}
          </Button>
        </details>
      )}
    </section>
  );
}
