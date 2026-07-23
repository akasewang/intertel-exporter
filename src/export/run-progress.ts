import type { ExportMonitorHandle, ExportMonitorState } from '../browser/overlay.js';
import type { LogEntry } from '../logger.js';
import type { MessageRecord } from '../types.js';

const MAX_LOG_LINES = 30;
const MAX_STREAM_ROWS = 6;
export const WORKBOOK_FILE = 'intertel-facebook-export.xlsx';

export type ConversationOutcome = 'completed' | 'partial' | 'failed' | 'skipped';

function clockTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '--:--:--';
  return parsed.toTimeString().slice(0, 8);
}

export function initialMonitorState(): ExportMonitorState {
  return {
    badge: 'STARTING',
    badgeTone: 'accent',
    title: 'Preparing the export',
    note: '',
    status: 'Keep this window open. Drag the panel by its header or minimize it with −.',
    statusTone: 'muted',
    trackState: 'running',
    processed: 0,
    total: 0,
    messages: 0,
    tiles: [],
    stream: [],
    streamCount: '',
    sheet: null,
    logs: [],
  };
}

function clipMessage(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim();
  if (single.length === 0) return '(no text)';
  return single.length > 90 ? `${single.slice(0, 90)}…` : single;
}

function messageTime(message: MessageRecord): string {
  if (message.timestamp_iso) {
    const parsed = new Date(message.timestamp_iso);
    if (!Number.isNaN(parsed.getTime())) return parsed.toTimeString().slice(0, 5);
  }
  return (message.timestamp_raw ?? '').slice(0, 5) || '--:--';
}

/**
 * Owns everything the operator sees about a run: the counters, what has reached the workbook and
 * the tail of the log. It works with or without an attached browser panel so a headless export
 * follows exactly the same code path.
 */
export class RunProgress {
  private state: ExportMonitorState = initialMonitorState();
  private monitor: ExportMonitorHandle | null = null;
  private readonly counts = {
    completed: 0,
    partial: 0,
    failed: 0,
    skipped: 0,
  };
  private written: { conversations: number; messages: number; at: string } | null = null;
  private tabs = 1;

  attach(monitor: ExportMonitorHandle | null): void {
    this.monitor = monitor;
    void this.push();
  }

  snapshot(): ExportMonitorState {
    return this.state;
  }

  private tiles(): ExportMonitorState['tiles'] {
    return [
      { label: 'Completed', value: this.counts.completed, tone: 'good' },
      {
        label: 'Partial',
        value: this.counts.partial,
        ...(this.counts.partial > 0 ? { tone: 'warn' as const } : {}),
      },
      {
        label: 'Failed',
        value: this.counts.failed,
        ...(this.counts.failed > 0 ? { tone: 'bad' as const } : {}),
      },
      { label: 'Skipped', value: this.counts.skipped },
    ];
  }

  private async push(patch: Partial<ExportMonitorState> = {}): Promise<void> {
    this.state = { ...this.state, ...patch, tiles: this.tiles() };
    if (this.monitor) await this.monitor.update(this.state);
  }

  log(entry: LogEntry): void {
    this.state.logs.push({
      time: clockTime(entry.time),
      level: entry.level,
      message: entry.message,
    });
    if (this.state.logs.length > MAX_LOG_LINES) {
      this.state.logs.splice(0, this.state.logs.length - MAX_LOG_LINES);
    }
    void this.push();
  }

  async discovering(discovered: number): Promise<void> {
    await this.push({
      badge: 'DISCOVERING',
      title: 'Reading the conversation list',
      note: `${discovered} conversation${discovered === 1 ? '' : 's'} found so far`,
      total: Math.max(this.state.total, discovered),
    });
  }

  async planned(total: number): Promise<void> {
    await this.push({
      badge: 'EXPORTING',
      total,
      note: `${total} conversation${total === 1 ? '' : 's'} queued for this run`,
    });
  }

  /** Records that the run is using more than one tab, so the panel can say so. */
  async parallel(tabs: number): Promise<void> {
    this.tabs = tabs;
    await this.push({ status: `Scraping ${tabs} conversations at a time, one per tab.` });
  }

  /** Called as a conversation is opened; `index` is zero-based. */
  async startConversation(index: number, label: string, conversationId: string): Promise<void> {
    await this.push({
      badge: 'EXPORTING',
      badgeTone: 'accent',
      title: label || conversationId,
      note:
        this.tabs > 1
          ? `Conversation ${index + 1} of ${this.state.total} · ${this.tabs} tabs running`
          : `Conversation ${index + 1} of ${this.state.total} · its row is outlined in the list`,
      stream: [],
      streamCount: '',
    });
  }

  /** Shows the newest messages read out of the open conversation as they are captured. */
  async capturing(messages: MessageRecord[]): Promise<void> {
    const tail = messages.slice(-MAX_STREAM_ROWS);
    await this.push({
      stream: tail.map((message) => ({
        time: messageTime(message),
        role: message.sender_role,
        text: clipMessage(message.chat),
      })),
      streamCount: `${messages.length} message${messages.length === 1 ? '' : 's'}`,
    });
  }

  async finishConversation(outcome: ConversationOutcome, messages: number): Promise<void> {
    this.counts[outcome] += 1;
    const processed =
      this.counts.completed + this.counts.partial + this.counts.failed + this.counts.skipped;
    await this.push({
      processed,
      messages: this.state.messages + messages,
      note: this.pendingWriteNote(processed),
    });
  }

  private pendingWriteNote(processed: number): string {
    if (!this.written) return `${processed} conversation(s) staged for the workbook`;
    const staged = processed - this.written.conversations;
    return staged > 0
      ? `${staged} conversation(s) staged since the last workbook write`
      : 'The workbook is up to date with every scraped conversation';
  }

  async wroteWorkbook(conversations: number, messages: number): Promise<void> {
    this.written = { conversations, messages, at: new Date().toISOString() };
    await this.push({
      sheet: {
        file: WORKBOOK_FILE,
        detail: `${conversations} conversation${conversations === 1 ? '' : 's'} · ${messages} message rows`,
        when: `saved ${clockTime(this.written.at)}`,
      },
    });
  }

  async finished(status: 'complete' | 'incomplete'): Promise<void> {
    await this.push({
      badge: status === 'complete' ? 'DONE' : 'INCOMPLETE',
      badgeTone: status === 'complete' ? 'accent' : 'optional',
      trackState: status === 'complete' ? 'done' : 'warn',
      title: status === 'complete' ? 'Export complete' : 'Export finished with gaps',
      note:
        status === 'complete'
          ? 'Every discovered Facebook conversation was exported.'
          : 'Check the Errors sheet and the run summary before using this export.',
      status: 'You can close this window; the files are already written.',
      statusTone: status === 'complete' ? 'muted' : 'warn',
      processed: this.state.total,
      stream: [],
      streamCount: '',
    });
  }

  async failed(message: string): Promise<void> {
    await this.push({
      badge: 'STOPPED',
      badgeTone: 'optional',
      trackState: 'failed',
      title: 'Export stopped',
      note: message,
      status: 'Progress was saved. Run the export again to resume.',
      statusTone: 'warn',
    });
  }
}
