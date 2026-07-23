import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it } from 'vitest';
import { exportCsv } from '../src/export/csv-exporter.js';
import { exportExcel } from '../src/export/excel-exporter.js';
import { exportJson } from '../src/export/json-exporter.js';
import { exportJsonl } from '../src/export/jsonl-exporter.js';
import type { RunSummary } from '../src/types.js';
import { fixtureRawConversation } from './fixtures.js';

const temporaryDirectories: string[] = [];
afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

const summary: RunSummary = {
  run_id: 'run-1',
  started_at: '2025-01-01T00:00:00.000Z',
  finished_at: '2025-01-01T00:01:00.000Z',
  duration_seconds: 60,
  detected_channel: 'facebook',
  conversations_discovered: 1,
  conversations_completed: 1,
  conversations_partial: 0,
  conversations_failed: 0,
  conversations_skipped_whatsapp: 0,
  conversations_skipped_unverified: 0,
  messages_exported: 2,
  duplicate_messages_removed: 0,
  attachments_found: 1,
  completeness_status: 'complete',
  warnings: [],
};

describe('exporters', () => {
  it('escapes multiline/quoted CSV and emits one message per row', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-export-'));
    temporaryDirectories.push(directory);
    await exportCsv(directory, [fixtureRawConversation()], []);
    const csv = await fs.readFile(path.join(directory, 'intertel-facebook-messages.csv'), 'utf8');
    expect(csv.split(/\r?\n/, 1)[0]).toContain('timestamp_iso,chat,message_type');
    expect(csv.split(/\r?\n/, 1)[0]).not.toMatch(/spanish|english/i);
    expect(csv).toContain('"Hola,\n""mundo"""');
    expect(csv.trim().split(/\r?\n/).length).toBeGreaterThan(3);
  });

  it('opens with a run summary cover sheet that states the completeness result', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-excel-'));
    temporaryDirectories.push(directory);
    await exportExcel(directory, [fixtureRawConversation()], [], summary);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(path.join(directory, 'intertel-facebook-export.xlsx'));

    expect(workbook.worksheets.map(({ name }) => name)).toEqual([
      'Run Summary',
      'Conversation View',
      'Conversations',
      'Messages',
      'Errors',
    ]);
    const cover = workbook.getWorksheet('Run Summary')!;
    expect(cover.getCell('B2').value).toBe('Intertel Facebook Export');
    expect(String(cover.getCell('B5').value)).toContain('COMPLETE');

    const labels = new Map<string, ExcelJS.CellValue>();
    cover.eachRow({ includeEmpty: false }, (row) => {
      const label = row.getCell(2).value;
      if (typeof label === 'string') labels.set(label, row.getCell(3).value);
    });
    expect(labels.get('Conversations exported')).toBe(1);
    expect(labels.get('Messages exported')).toBe(2);
    expect(labels.get('Errors recorded')).toBe(0);

    // Colour marks meaning only: no decorative fills anywhere on the cover.
    const decorated: string[] = [];
    cover.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      row.eachCell({ includeEmpty: false }, (cell, columnNumber) => {
        if (cell.fill && cell.fill.type === 'pattern' && cell.fill.pattern !== 'none') {
          decorated.push(`${rowNumber}:${columnNumber}`);
        }
      });
    });
    expect(decorated).toEqual([]);
  });

  it('groups the Conversation View into a collapsible, readable transcript', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-excel-'));
    temporaryDirectories.push(directory);
    await exportExcel(directory, [fixtureRawConversation()], [], summary);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(path.join(directory, 'intertel-facebook-export.xlsx'));

    const view = workbook.getWorksheet('Conversation View')!;
    expect(view.getRow(1).values).toEqual([
      undefined,
      '#',
      'Time',
      'Role',
      'Speaker',
      'Chat',
      'Attachments',
      'Type',
    ]);
    // Row 2 is the conversation band, row 3 its metadata, and the messages follow in the group.
    expect(String(view.getCell('A2').value)).toContain('Contacto');
    expect(String(view.getCell('A2').value)).toContain('2 messages');
    expect(view.getCell('A2').isMerged).toBe(true);
    expect(String(view.getCell('A3').value)).toContain('conversation-1');
    expect(view.getRow(4).outlineLevel).toBe(1);
    expect(view.getCell('A4').value).toBe(1);
    expect(view.getCell('C4').value).toBe('customer');
    expect(view.getCell('D4').value).toBe('Contacto');
    expect(view.getCell('E4').value).toBe('Hola,\n"mundo"');
    expect(view.getCell('B4').value).toBeInstanceOf(Date);
    expect(view.getCell('D5').value).toBe('Agente');
    expect(view.getCell('F5').value).toBe('file.pdf');
  });

  it('keeps the data sheets a scannable grid with typed dates and status colours', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-excel-'));
    temporaryDirectories.push(directory);
    await exportExcel(directory, [fixtureRawConversation()], [], summary);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(path.join(directory, 'intertel-facebook-export.xlsx'));

    const messages = workbook.getWorksheet('Messages')!;
    expect(messages.views[0]?.state).toBe('frozen');
    expect(messages.getCell('I1').value).toBe('Chat');
    expect(messages.getCell('I2').value).toBe('Hola,\n"mundo"');
    // A wrapped transcript would make one row fill the screen, so long text is never wrapped.
    expect(messages.getCell('I2').alignment?.wrapText).toBeFalsy();
    expect(messages.getCell('H2').value).toBeInstanceOf(Date);
    expect(messages.getCell('H2').numFmt).toBe('yyyy-mm-dd hh:mm');
    // A date column narrower than its format renders as ####, and Excel measures width in the
    // default font, so date cells must not be monospaced either.
    expect(messages.getColumn('H').width ?? 0).toBeGreaterThanOrEqual(19);
    expect(messages.getCell('H2').font?.name).toBe('Calibri');

    const conversations = workbook.getWorksheet('Conversations')!;
    const headers = conversations.getRow(1).values as string[];
    // The transcript blob moves to the last column so the metadata stays readable.
    expect(headers.at(-1)).toBe('Conversation Chat');
    const completeColumn = headers.indexOf('Is Complete');
    expect(conversations.getRow(1).getCell(completeColumn).value).toBe('Is Complete');
    const completeCell = conversations.getRow(2).getCell(completeColumn);
    expect(completeCell.value).toBe(true);
    expect(completeCell.font?.color?.argb).toBe('FF047857');
  });

  it('keeps emoji, keycap digits and bullets intact through the workbook', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-emoji-'));
    temporaryDirectories.push(directory);
    const record = fixtureRawConversation();
    const decorated = '1️⃣ Primero 😊\n2️⃣ Después ✅\n• Punto — guion';
    record.messages[0]!.chat = decorated;
    record.conversation.contact_name = 'María 😊';
    await exportExcel(directory, [record], [], summary);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(path.join(directory, 'intertel-facebook-export.xlsx'));
    const view = workbook.getWorksheet('Conversation View')!;
    expect(view.getCell('E4').value).toBe(decorated);
    expect(String(view.getCell('A2').value)).toContain('María 😊');
    expect(workbook.getWorksheet('Messages')!.getCell('I2').value).toBe(decorated);
    // Naming a font the reader may not have makes Excel substitute one that often cannot draw
    // emoji, so the workbook stays on Excel's own default.
    expect(view.getCell('E4').font?.name).toBe('Calibri');
  });

  it('writes one RAG JSONL record per conversation', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-jsonl-'));
    temporaryDirectories.push(directory);
    await exportJsonl(directory, [fixtureRawConversation()]);
    const lines = (await fs.readFile(path.join(directory, 'intertel-facebook-rag.jsonl'), 'utf8'))
      .trim()
      .split('\n');
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0]!);
    expect(record.messages).toHaveLength(2);
    expect(record.messages[0].chat).toBe('Hola,\n"mundo"');
    expect(record.chat).toBe(fixtureRawConversation().conversation.conversation_chat);
  });

  it('uses language-neutral field names in the structured JSON export', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'intertel-json-'));
    temporaryDirectories.push(directory);
    await exportJson(directory, [fixtureRawConversation()], summary);
    const exported = JSON.parse(
      await fs.readFile(path.join(directory, 'intertel-facebook-raw.json'), 'utf8'),
    );
    const record = exported.conversations[0];

    expect(record.conversation.conversation_chat).toContain('Hola');
    expect(record.messages[0].chat).toBe('Hola,\n"mundo"');
  });
});
