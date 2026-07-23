import path from 'node:path';
import ExcelJS from 'exceljs';
import type { ErrorRecord, MessageRecord, RawConversation, RunSummary } from '../types.js';
import { atomicWrite } from '../utils/files.js';
import { conversationColumns, messageColumns } from './csv-exporter.js';

/**
 * A deliberately flat palette. Colour marks meaning — a table header, a status, a problem — and
 * nothing else; there are no decorative washes behind data.
 */
const theme = {
  ink: 'FF1A1A1A',
  inkSoft: 'FF6B7280',
  header: 'FF1B3A5C',
  rule: 'FFD4DAE3',
  ruleSoft: 'FFEBEEF3',
  paper: 'FFFFFFFF',
  agent: 'FF1D4ED8',
  customer: 'FF047857',
  system: 'FF6B7280',
  good: 'FF047857',
  goodSoft: 'FFEAF6F0',
  warn: 'FFB45309',
  warnSoft: 'FFFDF4E7',
  bad: 'FFB91C1C',
  badSoft: 'FFFBEDED',
} as const;

/**
 * Calibri is Excel's own default: it exists in every installation and keeps the emoji fallback
 * chain intact. Naming a font the user may not have (Aptos, for example) makes Excel substitute
 * one, and the substitute frequently cannot render emoji or keycap sequences.
 */
const FONT = 'Calibri';
const MONO = 'Consolas';
const BODY_SIZE = 11;

const DATE_FORMAT = 'yyyy-mm-dd hh:mm';
/** Excel measures width in default-font characters, so a date needs room beyond its 16 glyphs. */
const DATE_WIDTH = 20;
const MAX_WIDTH = 80;

interface ColumnSpec {
  key: string;
  header: string;
  width?: number;
  minWidth?: number;
  format?: string;
  align?: 'left' | 'center' | 'right';
  mono?: boolean;
  wrap?: boolean;
}

function titleCase(value: string): string {
  return value
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function isDateColumn(column: string): boolean {
  return column.endsWith('_at') || column === 'timestamp_iso';
}

function excelValue(value: unknown, column: string): ExcelJS.CellValue {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'string' && isDateColumn(column) && !Number.isNaN(Date.parse(value))) {
    return new Date(value);
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return JSON.stringify(value);
}

function fill(target: ExcelJS.Cell | ExcelJS.Row, argb: string): void {
  target.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

function underline(argb: string = theme.ruleSoft): Partial<ExcelJS.Borders> {
  return { bottom: { style: 'hair', color: { argb } } };
}

/** Widths come from the real content so nothing renders as ####. */
function fitColumns(sheet: ExcelJS.Worksheet, specs: ColumnSpec[]): void {
  specs.forEach((spec, index) => {
    const column = sheet.getColumn(index + 1);
    if (spec.width) {
      column.width = spec.width;
      return;
    }
    let widest = spec.header.length;
    column.eachCell({ includeEmpty: false }, (cell, rowNumber) => {
      if (rowNumber === 1) return;
      const value = cell.value;
      const text =
        value instanceof Date
          ? DATE_FORMAT
          : value === null || value === undefined
            ? ''
            : `${value}`;
      const firstLine = text.split('\n')[0] ?? '';
      widest = Math.max(widest, Math.min(MAX_WIDTH, firstLine.length));
    });
    // Monospace runs wider than the default font Excel measures widths in.
    const padding = spec.mono ? 4 : 2;
    column.width = Math.min(MAX_WIDTH, Math.max(spec.minWidth ?? 9, widest + padding));
  });
}

function writeHeader(sheet: ExcelJS.Worksheet, specs: ColumnSpec[]): void {
  // Declared widths apply immediately; fitColumns later refines the ones left to the content.
  sheet.columns = specs.map(({ key, width }) => (width ? { key, width } : { key }));
  const row = sheet.getRow(1);
  specs.forEach((spec, index) => {
    const cell = row.getCell(index + 1);
    cell.value = spec.header;
    cell.alignment = { vertical: 'middle', horizontal: spec.align ?? 'left' };
  });
  row.font = { name: FONT, size: BODY_SIZE, bold: true, color: { argb: theme.paper } };
  fill(row, theme.header);
  row.height = 22;
  row.commit();

  sheet.views = [{ state: 'frozen', ySplit: 1, showGridLines: false }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: specs.length } };
  sheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
}

function styleBody(sheet: ExcelJS.Worksheet, specs: ColumnSpec[]): void {
  for (let index = 2; index <= sheet.rowCount; index += 1) {
    const row = sheet.getRow(index);
    specs.forEach((spec, columnIndex) => {
      const cell = row.getCell(columnIndex + 1);
      cell.font = { name: spec.mono ? MONO : FONT, size: spec.mono ? 10 : BODY_SIZE };
      cell.alignment = {
        vertical: 'top',
        horizontal: spec.align ?? 'left',
        wrapText: spec.wrap ?? false,
      };
      if (spec.format) cell.numFmt = spec.format;
      cell.border = underline();
    });
    row.height = 16;
  }
}

function speakerName(record: RawConversation, message: MessageRecord): string {
  if (message.sender_name) return message.sender_name;
  if (message.sender_role === 'customer') return record.conversation.contact_name ?? 'Contact';
  if (message.sender_role === 'agent') return record.conversation.assigned_agent ?? 'Agent';
  if (message.sender_role === 'system') return 'System';
  return 'Unknown';
}

function roleColor(role: string | undefined): string {
  if (role === 'agent') return theme.agent;
  if (role === 'customer') return theme.customer;
  return theme.system;
}

function shortDate(value: string | null): string {
  if (!value) return '—';
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return value;
  return new Date(parsed).toISOString().slice(0, 16).replace('T', ' ');
}

function estimatedLines(text: string, charactersPerLine: number): number {
  return text
    .split('\n')
    .reduce((total, part) => total + Math.max(1, Math.ceil(part.length / charactersPerLine)), 0);
}

/* --------------------------------------------------------------------------------------------
 * Run Summary — a typographic cover sheet, no colour blocks
 * ------------------------------------------------------------------------------------------ */

function addRunSummary(
  workbook: ExcelJS.Workbook,
  records: RawConversation[],
  errors: ErrorRecord[],
  summary: RunSummary,
): void {
  const sheet = workbook.addWorksheet('Run Summary', {
    properties: { tabColor: { argb: theme.header } },
    views: [{ state: 'normal', showGridLines: false }],
  });
  sheet.columns = [{ width: 2 }, { width: 34 }, { width: 16 }, { width: 46 }, { width: 2 }];

  const complete = summary.completeness_status === 'complete';
  let row = 2;

  const title = sheet.getCell(row, 2);
  title.value = 'Intertel Facebook Export';
  title.font = { name: FONT, size: 18, bold: true, color: { argb: theme.ink } };
  sheet.getRow(row).height = 26;
  row += 1;

  const subtitle = sheet.getCell(row, 2);
  subtitle.value = `${summary.detected_channel} · ${shortDate(summary.started_at)} → ${shortDate(summary.finished_at)} · run ${summary.run_id}`;
  subtitle.font = { name: FONT, size: 10, color: { argb: theme.inkSoft } };
  sheet.mergeCells(row, 2, row, 4);
  row += 2;

  const verdict = sheet.getCell(row, 2);
  verdict.value = complete
    ? 'COMPLETE — every discovered Facebook conversation was exported and verified'
    : 'INCOMPLETE — the evidence below does not prove a full export';
  verdict.font = {
    name: FONT,
    size: 12,
    bold: true,
    color: { argb: complete ? theme.good : theme.warn },
  };
  sheet.mergeCells(row, 2, row, 4);
  sheet.getRow(row).height = 20;
  row += 2;

  const section = (label: string): void => {
    const cell = sheet.getCell(row, 2);
    cell.value = label;
    cell.font = { name: FONT, size: 9, bold: true, color: { argb: theme.inkSoft } };
    cell.border = { bottom: { style: 'thin', color: { argb: theme.rule } } };
    sheet.getCell(row, 3).border = { bottom: { style: 'thin', color: { argb: theme.rule } } };
    sheet.getCell(row, 4).border = { bottom: { style: 'thin', color: { argb: theme.rule } } };
    row += 1;
  };

  const metric = (label: string, value: ExcelJS.CellValue, tone?: string): void => {
    const labelCell = sheet.getCell(row, 2);
    labelCell.value = label;
    labelCell.font = { name: FONT, size: BODY_SIZE, color: { argb: theme.ink } };
    labelCell.border = underline();
    const valueCell = sheet.getCell(row, 3);
    valueCell.value = value;
    valueCell.font = {
      name: FONT,
      size: BODY_SIZE,
      bold: Boolean(tone),
      color: { argb: tone ?? theme.ink },
    };
    valueCell.alignment = { horizontal: 'right' };
    if (value instanceof Date) valueCell.numFmt = DATE_FORMAT;
    valueCell.border = underline();
    sheet.getCell(row, 4).border = underline();
    row += 1;
  };

  section('RESULT');
  metric('Conversations exported', summary.conversations_completed, theme.good);
  metric('Messages exported', summary.messages_exported);
  metric('Attachments found', summary.attachments_found);
  row += 1;

  section('COVERAGE');
  metric('Conversations discovered', summary.conversations_discovered);
  metric('Partial', summary.conversations_partial, summary.conversations_partial ? theme.warn : '');
  metric('Failed', summary.conversations_failed, summary.conversations_failed ? theme.bad : '');
  metric('Skipped — WhatsApp', summary.conversations_skipped_whatsapp);
  metric('Skipped — unverified channel', summary.conversations_skipped_unverified);
  metric('Duplicate messages removed', summary.duplicate_messages_removed);
  metric('Errors recorded', errors.length, errors.length ? theme.bad : '');
  row += 1;

  section('RUN');
  metric('Started', new Date(summary.started_at));
  metric('Finished', new Date(summary.finished_at));
  metric('Duration (minutes)', Math.round(summary.duration_seconds / 6) / 10);
  row += 1;

  section('WARNINGS');
  const warnings = summary.warnings.length > 0 ? summary.warnings : ['None reported.'];
  for (const warning of warnings) {
    const cell = sheet.getCell(row, 2);
    cell.value = warning;
    cell.font = {
      name: FONT,
      size: BODY_SIZE,
      color: { argb: summary.warnings.length > 0 ? theme.warn : theme.inkSoft },
    };
    cell.alignment = { wrapText: true, vertical: 'top' };
    sheet.mergeCells(row, 2, row, 4);
    sheet.getRow(row).height = Math.min(64, 15 * estimatedLines(warning, 100));
    row += 1;
  }
  row += 1;

  section('SHEETS');
  const guide: Array<[string, string]> = [
    ['Conversation View', `Readable transcript, one group per conversation (${records.length})`],
    ['Conversations', 'One row per conversation with all metadata'],
    ['Messages', 'One row per message for pivots and analysis'],
    ['Errors', `Failed, partial and skipped records (${errors.length})`],
  ];
  for (const [name, description] of guide) {
    const nameCell = sheet.getCell(row, 2);
    nameCell.value = name;
    nameCell.font = { name: FONT, size: BODY_SIZE, bold: true, color: { argb: theme.header } };
    nameCell.border = underline();
    const descriptionCell = sheet.getCell(row, 3);
    descriptionCell.value = description;
    descriptionCell.font = { name: FONT, size: BODY_SIZE, color: { argb: theme.inkSoft } };
    descriptionCell.border = underline();
    sheet.mergeCells(row, 3, row, 4);
    row += 1;
  }

  sheet.pageSetup = { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
}

/* --------------------------------------------------------------------------------------------
 * Conversation View — the readable transcript
 * ------------------------------------------------------------------------------------------ */

const conversationViewColumns: ColumnSpec[] = [
  { key: 'message_index', header: '#', width: 5, align: 'right', mono: true },
  { key: 'timestamp', header: 'Time', width: DATE_WIDTH, format: DATE_FORMAT },
  { key: 'speaker_role', header: 'Role', width: 11, align: 'center' },
  { key: 'speaker_name', header: 'Speaker', width: 24 },
  { key: 'chat', header: 'Chat', width: 92, wrap: true },
  { key: 'attachments', header: 'Attachments', width: 28, wrap: true },
  { key: 'message_type', header: 'Type', width: 12 },
];

function addConversationView(workbook: ExcelJS.Workbook, records: RawConversation[]): void {
  const sheet = workbook.addWorksheet('Conversation View', {
    properties: { tabColor: { argb: theme.agent }, outlineLevelRow: 1 },
  });
  writeHeader(sheet, conversationViewColumns);
  // Filtering would hide the band a message belongs to; the collapsible groups replace it.
  delete sheet.autoFilter;
  const lastColumn = conversationViewColumns.length;

  for (const record of records) {
    const { conversation } = record;
    const band = sheet.addRow([]);
    band.getCell(1).value = [
      conversation.contact_name ?? 'Unknown contact',
      `${conversation.message_count} message${conversation.message_count === 1 ? '' : 's'}`,
      `${shortDate(conversation.first_message_at)} → ${shortDate(conversation.last_message_at)}`,
      conversation.status ?? 'no status',
      conversation.is_complete ? 'complete' : 'INCOMPLETE',
    ].join('   ·   ');
    sheet.mergeCells(band.number, 1, band.number, lastColumn);
    band.getCell(1).font = {
      name: FONT,
      size: 12,
      bold: true,
      color: { argb: conversation.is_complete ? theme.ink : theme.bad },
    };
    band.getCell(1).alignment = { vertical: 'middle' };
    for (let column = 1; column <= lastColumn; column += 1) {
      band.getCell(column).border = {
        top: { style: 'medium', color: { argb: theme.header } },
        bottom: { style: 'hair', color: { argb: theme.rule } },
      };
    }
    band.height = 22;

    const meta = sheet.addRow([]);
    meta.getCell(1).value = [
      conversation.conversation_id,
      conversation.assigned_agent ? `agent ${conversation.assigned_agent}` : 'unassigned',
      conversation.team ?? 'no team',
      conversation.labels.length ? conversation.labels.join(', ') : 'no labels',
    ].join('   ·   ');
    sheet.mergeCells(meta.number, 1, meta.number, lastColumn);
    meta.getCell(1).font = { name: MONO, size: 9, color: { argb: theme.inkSoft } };
    meta.height = 14;
    meta.outlineLevel = 1;

    for (const message of record.messages) {
      const attachments = (
        message.attachment_names.length ? message.attachment_names : message.attachment_urls
      ).join('\n');
      const row = sheet.addRow({
        message_index: message.message_index + 1,
        timestamp: excelValue(message.timestamp_iso ?? message.timestamp_raw, 'timestamp_iso'),
        speaker_role: message.sender_role,
        speaker_name: speakerName(record, message),
        chat: message.chat,
        attachments,
        message_type: message.message_type,
      });
      row.outlineLevel = 1;
      row.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
        const spec = conversationViewColumns[columnNumber - 1]!;
        cell.font = { name: spec.mono ? MONO : FONT, size: spec.mono ? 10 : BODY_SIZE };
        cell.alignment = {
          vertical: 'top',
          horizontal: spec.align ?? 'left',
          wrapText: spec.wrap ?? false,
        };
        if (spec.format) cell.numFmt = spec.format;
        cell.border = underline();
      });
      // The speaker is the only coloured thing on the row; the message keeps a plain background.
      const roleCell = row.getCell(3);
      roleCell.font = {
        name: FONT,
        size: 10,
        bold: true,
        color: { argb: roleColor(message.sender_role) },
      };
      row.getCell(4).font = {
        name: FONT,
        size: BODY_SIZE,
        color: { argb: roleColor(message.sender_role) },
      };
      row.getCell(2).font = { name: FONT, size: 10, color: { argb: theme.inkSoft } };
      row.height = Math.min(150, Math.max(16, 2 + 14 * estimatedLines(message.chat, 95)));
    }

    if (record.messages.length === 0) {
      const empty = sheet.addRow([]);
      empty.getCell(1).value = 'No messages were captured for this conversation.';
      sheet.mergeCells(empty.number, 1, empty.number, lastColumn);
      empty.getCell(1).font = {
        name: FONT,
        size: BODY_SIZE,
        italic: true,
        color: { argb: theme.bad },
      };
      empty.outlineLevel = 1;
    }

    sheet.addRow([]).height = 6;
  }
}

/* --------------------------------------------------------------------------------------------
 * Data sheets
 * ------------------------------------------------------------------------------------------ */

function specFor(key: string): ColumnSpec {
  const header = titleCase(key);
  if (isDateColumn(key)) return { key, header, width: DATE_WIDTH, format: DATE_FORMAT };
  if (key === 'chat' || key === 'conversation_chat') return { key, header, width: 90 };
  if (key === 'completeness_notes') return { key, header, width: 40 };
  if (key === 'message') return { key, header, width: 52 };
  if (key === 'attachment_urls' || key === 'attachment_names') return { key, header, width: 32 };
  if (key === 'message_count' || key === 'message_index') {
    return { key, header, width: 10, align: 'right' };
  }
  if (key.endsWith('_id')) return { key, header, mono: true, minWidth: 14 };
  if (key === 'is_complete' || key === 'is_internal_note') {
    return { key, header, width: 13, align: 'center' };
  }
  return { key, header, minWidth: 12 };
}

function addTabularSheet<TRow extends Record<string, unknown>>(
  workbook: ExcelJS.Workbook,
  name: string,
  tabColor: string,
  columns: readonly string[],
  rows: TRow[],
): { sheet: ExcelJS.Worksheet; specs: ColumnSpec[] } {
  const specs = columns.map(specFor);
  const sheet = workbook.addWorksheet(name, { properties: { tabColor: { argb: tabColor } } });
  writeHeader(sheet, specs);
  for (const source of rows) {
    sheet.addRow(Object.fromEntries(specs.map(({ key }) => [key, excelValue(source[key], key)])));
  }
  styleBody(sheet, specs);
  fitColumns(sheet, specs);
  return { sheet, specs };
}

/** Colours only the status cell itself, so the rest of the row stays plain. */
function paintStatusColumn(sheet: ExcelJS.Worksheet, columns: string[], columnKey: string): void {
  const index = columns.indexOf(columnKey);
  if (index === -1) return;
  sheet.getColumn(index + 1).eachCell({ includeEmpty: false }, (cell, rowNumber) => {
    if (rowNumber === 1) return;
    const value = String(cell.value ?? '').toLowerCase();
    const palette =
      value === 'failed' || value === 'false'
        ? { text: theme.bad, background: theme.badSoft }
        : value === 'partial' || value.startsWith('skipped') || value === 'warning'
          ? { text: theme.warn, background: theme.warnSoft }
          : value === 'completed' || value === 'true'
            ? { text: theme.good, background: theme.goodSoft }
            : null;
    if (!palette) return;
    cell.font = { name: FONT, size: BODY_SIZE, bold: true, color: { argb: palette.text } };
    fill(cell, palette.background);
    cell.alignment = { ...cell.alignment, horizontal: 'center' };
  });
}

export async function exportExcel(
  outputDirectory: string,
  records: RawConversation[],
  errors: ErrorRecord[],
  summary: RunSummary,
): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Intertel Facebook Exporter';
  workbook.created = new Date();

  addRunSummary(workbook, records, errors, summary);
  addConversationView(workbook, records);

  // The transcript blob is a wall of text in a grid, so it sits in the last column.
  const conversationSheetColumns = [
    ...conversationColumns.filter((column) => column !== 'conversation_chat'),
    'conversation_chat',
  ];
  const conversations = addTabularSheet(
    workbook,
    'Conversations',
    theme.customer,
    conversationSheetColumns,
    records.map(({ conversation }) => conversation),
  );
  paintStatusColumn(conversations.sheet, conversationSheetColumns, 'is_complete');

  const messages = addTabularSheet(
    workbook,
    'Messages',
    theme.inkSoft,
    messageColumns,
    records.flatMap(({ messages: values }) => values),
  );
  paintStatusColumn(messages.sheet, [...messageColumns], 'scrape_status');

  const errorColumns = [
    'conversation_id',
    'stage',
    'status',
    'code',
    'message',
    'occurred_at',
    'screenshot',
  ] as const;
  const errorSheet = addTabularSheet(workbook, 'Errors', theme.bad, errorColumns, errors);
  paintStatusColumn(errorSheet.sheet, [...errorColumns], 'status');

  const buffer = await workbook.xlsx.writeBuffer();
  await atomicWrite(
    path.join(outputDirectory, 'intertel-facebook-export.xlsx'),
    new Uint8Array(buffer),
    false,
    true,
  );
}
