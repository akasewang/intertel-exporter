import type { Page } from 'playwright';
import type { DiscoveredConversation, SelectorConfig } from '../types.js';
import { cardIdentitySource, helpersSource } from '../scraper/dom-extract.js';

export type OverlayButtonKind = 'primary' | 'secondary' | 'warning';
export type OverlayBadgeTone = 'accent' | 'optional';

export interface OverlayButton<TAction extends string = string> {
  label: string;
  action: TAction;
  kind: OverlayButtonKind;
}

export type SketchKind = 'frame' | 'row' | 'stack' | 'bubble' | 'chip' | 'text' | 'line' | 'avatar';

export interface SketchNode {
  kind: SketchKind;
  label?: string;
  target?: boolean;
  muted?: boolean;
  grow?: boolean;
  direction?: 'row' | 'column';
  align?: 'start' | 'end';
  width?: 'sm' | 'md' | 'lg' | 'full';
  children?: SketchNode[];
}

export interface OverlayPanelOptions<TAction extends string = string> {
  title: string;
  note?: string;
  eyebrow?: string;
  badge?: string;
  badgeTone?: OverlayBadgeTone;
  status?: string;
  sketch?: SketchNode[];
  buttons: Array<OverlayButton<TAction>>;
}

export interface OverlayDialogOptions<
  TAction extends string = string,
> extends OverlayPanelOptions<TAction> {
  selector?: string | null;
}

export interface OverlayPromptHandle<TAction extends string = string> {
  action: Promise<TAction>;
  dismiss: () => Promise<void>;
}

const OVERLAY_HOST_ATTRIBUTE = 'data-intertel-overlay';

const panelCss = `
:host { all: initial; }
*, *::before, *::after { box-sizing: border-box; }

.panel {
  --accent: #4f8df7;
  --surface: #0d0f14;
  --surface-raised: #141821;
  --surface-sunken: #090b0f;
  --line: rgba(255, 255, 255, 0.11);
  --line-soft: rgba(255, 255, 255, 0.06);
  --text: #e8eaef;
  --text-muted: #8b93a3;
  --text-dim: #626a79;
  --good: #3fb07a;
  --warn: #e0a93f;
  --bad: #e0625b;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Courier New", monospace;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 13px;
  line-height: 1.45;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.4), 0 16px 40px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
  max-height: calc(100vh - 32px);
  overflow: hidden;
  animation: intertel-panel-in 130ms ease-out both;
}

@keyframes intertel-panel-in {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
}
@keyframes intertel-row-in {
  from { opacity: 0; transform: translateX(-6px); }
  to { opacity: 1; transform: none; }
}
@keyframes intertel-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
@media (prefers-reduced-motion: reduce) {
  .panel, .stream-row, .live-dot { animation: none !important; }
}


.head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 6px 7px 10px;
  background: var(--surface-raised);
  border-bottom: 1px solid var(--line-soft);
  cursor: grab;
  user-select: none;
  touch-action: none;
}
.head:hover { background: #181d27; }
.head:active { cursor: grabbing; }
.panel.is-min .head { border-bottom: 0; }

.eyebrow {
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-dim);
  white-space: nowrap;
}
.eyebrow:empty { display: none; }
.panel.is-min .eyebrow { display: none; }

.badge {
  flex: none;
  padding: 3px 6px;
  border: 1px solid rgba(79, 141, 247, 0.35);
  background: rgba(79, 141, 247, 0.1);
  color: #9fc0ff;
  font-family: var(--mono);
  font-size: 10px;
  line-height: 1.2;
  letter-spacing: 0.08em;
  white-space: nowrap;
}
.badge:empty { display: none; }
.badge[data-tone="optional"] {
  border-color: rgba(224, 169, 63, 0.4);
  background: rgba(224, 169, 63, 0.1);
  color: #e8c88a;
}

.mini-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.panel:not(.is-min) .mini-title { visibility: hidden; }

.icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font-family: var(--mono);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.icon:hover { background: rgba(255, 255, 255, 0.08); color: var(--text); }
.icon:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }


.content {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 11px 12px 12px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.16) transparent;
}
.panel.is-min .content { display: none; }

.title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -0.005em;
  color: #f4f6fa;
  overflow-wrap: anywhere;
}
.title:empty { display: none; }

.note {
  margin: 0;
  color: #a7aebd;
  font-size: 12.5px;
  white-space: pre-line;
}
.note:empty { display: none; }

.cap {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-dim);
}
.cap b { margin-left: auto; font-weight: 500; color: var(--text-muted); letter-spacing: 0.06em; }


.sketch {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px;
  border: 1px solid var(--line-soft);
  background: var(--surface-sunken);
}
.sketch:empty { display: none; }

.sk { display: flex; align-items: center; gap: 6px; min-width: 0; }

.sk-frame {
  flex: 1 1 0;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding: 7px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(255, 255, 255, 0.02);
}

.sk-caption {
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: var(--mono);
  font-size: 8.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-dim);
}
.sk-body { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.sk-body[data-direction="row"] { flex-direction: row; align-items: stretch; }

.sk-row {
  padding: 5px 6px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(255, 255, 255, 0.03);
}

.sk-stack { flex: 1 1 auto; flex-direction: column; align-items: stretch; gap: 4px; }

.sk-bubble {
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  align-self: flex-start;
  width: 76%;
  padding: 5px 7px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(255, 255, 255, 0.03);
}
.sk-bubble > .sk-row { align-self: stretch; padding: 0; border: 0; background: none; }
.sk-bubble[data-align="end"] {
  align-self: flex-end;
  width: 64%;
  border-color: rgba(79, 141, 247, 0.22);
  background: rgba(79, 141, 247, 0.1);
}

.sk-chip {
  flex: none;
  padding: 2px 7px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: #c3c9d4;
  font-size: 10px;
  white-space: nowrap;
}

.sk-text {
  padding: 1px 2px;
  color: #c3c9d4;
  font-size: 10.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sk-line { flex: none; height: 5px; width: 48%; background: rgba(255, 255, 255, 0.14); }
.sk-line[data-width="sm"] { width: 26%; }
.sk-line[data-width="lg"] { width: 72%; }
.sk-line[data-width="full"] { width: 100%; }

.sk-avatar { flex: none; width: 16px; height: 16px; border-radius: 50%; background: rgba(255, 255, 255, 0.13); }
.sk-ring {
  flex: none;
  width: 11px;
  height: 11px;
  border: 2px solid rgba(255, 255, 255, 0.16);
  border-top-color: #fca311;
  border-radius: 50%;
}

.sk[data-muted="true"] { opacity: 0.55; }
.sk[data-grow="true"] { flex: 1 1 auto; }

.sk-mark {
  flex: none;
  margin-left: auto;
  align-self: center;
  white-space: nowrap;
  padding: 1px 5px;
  border: 1px solid rgba(252, 163, 17, 0.45);
  background: rgba(252, 163, 17, 0.12);
  color: #fca311;
  font-family: var(--mono);
  font-size: 8.5px;
  letter-spacing: 0.09em;
}
.sk-row > .sk-mark { margin-left: 0; }

.sk[data-sketch-target="true"] {
  outline: 2px solid #fca311;
  outline-offset: 1px;
  border-color: rgba(252, 163, 17, 0.4);
  background: rgba(252, 163, 17, 0.1);
  opacity: 1;
}
.sk-line[data-sketch-target="true"] { background: #fca311; }


.rules { display: flex; flex-direction: column; gap: 5px; }
.rules:empty { display: none; }

.rule {
  padding: 6px 8px;
  border-left: 2px solid;
  font-size: 12.5px;
}
.rule b { font-weight: 600; letter-spacing: 0.02em; }
.rule[data-tone="do"] { border-color: var(--good); background: rgba(63, 176, 122, 0.08); color: #cfe7db; }
.rule[data-tone="dont"] { border-color: var(--bad); background: rgba(224, 98, 91, 0.08); color: #efd2d0; }


.progress { display: flex; flex-direction: column; gap: 6px; }
.progress:empty { display: none; }

.progress-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-muted);
}
.progress-head b { color: var(--text); font-weight: 600; letter-spacing: 0.02em; }
.progress-head .pct { margin-left: auto; color: var(--accent); }

.meter { display: flex; gap: 2px; height: 12px; }
.meter i {
  flex: 1 1 0;
  min-width: 1px;
  background: rgba(255, 255, 255, 0.09);
  transition: background 160ms ease;
}
.meter i[data-on="true"] { background: var(--accent); }
.meter[data-state="done"] i[data-on="true"] { background: var(--good); }
.meter[data-state="warn"] i[data-on="true"] { background: var(--warn); }
.meter[data-state="failed"] i[data-on="true"] { background: var(--bad); }
.meter[data-state="running"] i[data-head="true"] { animation: intertel-pulse 1.1s ease-in-out infinite; }


.tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1px; background: var(--line-soft); border: 1px solid var(--line-soft); }
.tiles:empty { display: none; }
.tile { padding: 6px 7px; background: var(--surface); }
.tile b {
  display: block;
  font-family: var(--mono);
  font-size: 15px;
  font-weight: 500;
  line-height: 1.15;
  color: var(--text);
}
.tile span {
  display: block;
  margin-top: 2px;
  font-family: var(--mono);
  font-size: 8.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-dim);
}
.tile[data-tone="good"] b { color: #7fd3aa; }
.tile[data-tone="warn"] b { color: #e8c88a; }
.tile[data-tone="bad"] b { color: #f0918b; }


.stream { display: flex; flex-direction: column; gap: 5px; }
.stream:empty { display: none; }

.stream-body {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line-soft);
  background: var(--surface-sunken);
  max-height: 128px;
  overflow: hidden;
}
.stream-row {
  display: flex;
  align-items: baseline;
  gap: 7px;
  padding: 4px 7px;
  border-left: 2px solid transparent;
  border-bottom: 1px solid var(--line-soft);
  font-size: 11.5px;
  animation: intertel-row-in 180ms ease-out both;
}
.stream-row:last-child { border-bottom: 0; }
.stream-row time { flex: none; font-family: var(--mono); font-size: 10px; color: var(--text-dim); }
.stream-row .who {
  flex: none;
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.stream-row .msg {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #b9c0cd;
}
.stream-row[data-role="agent"] { border-left-color: var(--accent); }
.stream-row[data-role="agent"] .who { color: #7ea9f5; }
.stream-row[data-role="customer"] { border-left-color: var(--good); }
.stream-row[data-role="customer"] .who { color: #7fd3aa; }
.stream-row[data-role="system"] { border-left-color: var(--text-dim); }
.stream-row[data-role="system"] .who { color: var(--text-muted); }

.live-dot {
  display: inline-block;
  width: 5px;
  height: 5px;
  background: var(--accent);
  animation: intertel-pulse 1.1s ease-in-out infinite;
}


.sheet-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
  padding: 6px 8px;
  border-left: 2px solid var(--good);
  background: rgba(63, 176, 122, 0.07);
  font-size: 11.5px;
  color: #b7d9c8;
}
.sheet-line:empty { display: none; }
.sheet-line .file { font-family: var(--mono); font-size: 10.5px; color: #7fd3aa; white-space: nowrap; }
.sheet-line .when { margin-left: auto; font-family: var(--mono); font-size: 10px; color: var(--text-dim); }
.sheet-line .detail { flex-basis: 100%; color: var(--text-muted); }


.log { display: flex; flex-direction: column; gap: 5px; }
.log:empty { display: none; }

.log-body {
  display: flex;
  flex-direction: column;
  max-height: 116px;
  overflow-y: auto;
  border: 1px solid var(--line-soft);
  background: var(--surface-sunken);
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 1.5;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.16) transparent;
}
.log-line {
  display: flex;
  gap: 7px;
  padding: 2px 7px 2px 5px;
  border-left: 2px solid transparent;
  color: #949cab;
}
.log-line time { flex: none; color: var(--text-dim); }
.log-line span { min-width: 0; overflow-wrap: anywhere; }
.log-line[data-level="warn"] { border-left-color: var(--warn); color: #e8c88a; }
.log-line[data-level="error"] { border-left-color: var(--bad); color: #f0918b; }
.log-line[data-level="debug"] { color: var(--text-dim); }


.status { margin: 0; font-size: 11.5px; color: var(--text-muted); }
.status:empty { display: none; }
.status[data-tone="warn"] { color: #e8c88a; }
.status[data-tone="ok"] { color: #7fd3aa; }

.target {
  margin: 0;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.target:empty { display: none; }


.tools { display: flex; flex-wrap: wrap; gap: 6px; }
.tools:empty { display: none; }

.actions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(118px, 1fr));
  gap: 6px;
}
.actions:empty { display: none; }
.actions > .btn:only-child { justify-self: end; min-width: 132px; }

.btn {
  appearance: none;
  padding: 8px 10px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: #1b2029;
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.25;
  text-align: center;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}
.btn:hover { background: #232936; border-color: rgba(255, 255, 255, 0.2); }
.btn:active { background: #1b2029; }
.btn:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
.btn[data-kind="primary"] { border-color: #3b7ff5; background: #3b7ff5; color: #ffffff; }
.btn[data-kind="primary"]:hover { background: #4a8bfa; border-color: #4a8bfa; }
.btn[data-kind="warning"] {
  border-color: rgba(224, 169, 63, 0.35);
  background: rgba(224, 169, 63, 0.1);
  color: #e8c88a;
}
.btn[data-kind="warning"]:hover { background: rgba(224, 169, 63, 0.18); }
.btn[data-kind="ghost"] {
  padding: 6px 9px;
  border-color: var(--line);
  background: transparent;
  color: var(--text-muted);
  font-size: 11.5px;
}
.btn[data-kind="ghost"]:hover { background: rgba(255, 255, 255, 0.05); color: var(--text); }
.btn[data-kind="ghost"][aria-pressed="true"] { border-color: rgba(34, 211, 238, 0.4); color: #7fdbe8; }
`;

const panelHtml = `
<div class="panel" data-role="panel" role="dialog" aria-label="Intertel exporter panel">
  <header class="head" data-role="head" title="Drag to move · double-click to minimize">
    <span class="eyebrow" data-role="eyebrow"></span>
    <span class="badge" data-role="badge"></span>
    <span class="mini-title" data-role="mini-title"></span>
    <button class="icon" type="button" data-role="toggle" aria-label="Minimize panel">
      <span data-role="toggle-glyph" aria-hidden="true">&#8722;</span>
    </button>
  </header>
  <div class="content" data-role="content">
    <h2 class="title" data-role="title"></h2>
    <p class="note" data-role="note"></p>
    <div class="sketch" data-role="sketch"></div>
    <div class="progress" data-role="progress"></div>
    <div class="tiles" data-role="tiles"></div>
    <div class="stream" data-role="stream"></div>
    <div class="sheet-line" data-role="sheet"></div>
    <div class="log" data-role="log"></div>
    <div class="rules" data-role="rules"></div>
    <p class="status" data-role="status"></p>
    <p class="target" data-role="target"></p>
    <div class="tools" data-role="tools"></div>
    <div class="actions" data-role="actions"></div>
  </div>
</div>
`;

export const overlayShellSource = `
const PANEL_CSS = ${JSON.stringify(panelCss)};
const PANEL_HTML = ${JSON.stringify(panelHtml)};
const PANEL_HOST_ATTRIBUTE = ${JSON.stringify(OVERLAY_HOST_ATTRIBUTE)};

const createSketchMark = () => {
  const mark = document.createElement('span');
  mark.className = 'sk-mark';
  mark.textContent = 'CLICK';
  return mark;
};

const SKETCH_LEAVES = ['text', 'chip', 'line', 'avatar'];

const renderSketch = (nodes, parent) => {
  for (const node of nodes || []) {
    const element = document.createElement('div');
    element.className = 'sk sk-' + node.kind;
    if (node.align) element.setAttribute('data-align', node.align);
    if (node.width) element.setAttribute('data-width', node.width);
    if (node.muted) element.setAttribute('data-muted', 'true');
    if (node.grow) element.setAttribute('data-grow', 'true');
    if (node.target) element.setAttribute('data-sketch-target', 'true');

    let container = element;
    if (node.kind === 'frame') {
      const caption = document.createElement('div');
      caption.className = 'sk-caption';
      const captionText = document.createElement('span');
      captionText.textContent = node.label || '';
      caption.appendChild(captionText);
      if (node.target) caption.appendChild(createSketchMark());
      element.appendChild(caption);
      container = document.createElement('div');
      container.className = 'sk-body';
      if (node.direction === 'row') container.setAttribute('data-direction', 'row');
      element.appendChild(container);
    } else {
      if (node.label) {
        const label = document.createElement('span');
        label.textContent = node.label;
        element.appendChild(label);
      }
    }

    renderSketch(node.children, container);
    parent.appendChild(element);
    if (!node.target || node.kind === 'frame') continue;
    if (SKETCH_LEAVES.indexOf(node.kind) === -1) element.appendChild(createSketchMark());
    else parent.appendChild(createSketchMark());
  }
};

const PANEL_WIDTH = 'min(380px, calc(100vw - 32px))';

const createIntertelPanel = (spec) => {
  const scope = globalThis;
  if (!scope.__intertelPanelPlacement) {
    scope.__intertelPanelPlacement = { left: null, top: null, minimized: false };
  }
  const placement = scope.__intertelPanelPlacement;

  for (const stale of document.querySelectorAll('[' + PANEL_HOST_ATTRIBUTE + ']')) {
    stale.remove();
  }

  const host = document.createElement('div');
  host.setAttribute(PANEL_HOST_ATTRIBUTE, 'panel');
  const setHostStyle = (declarations) => {
    for (const property of Object.keys(declarations)) {
      host.style.setProperty(property, declarations[property], 'important');
    }
  };
  setHostStyle({
    position: 'fixed',
    'z-index': '2147483647',
    display: 'block',
    margin: '0',
    padding: '0',
    border: '0',
    width: PANEL_WIDTH,
    'max-width': 'calc(100vw - 32px)',
    'color-scheme': 'dark'
  });

  const applyPlacement = () => {
    if (placement.left === null || placement.top === null) {
      setHostStyle({ top: '16px', right: '16px', left: 'auto', bottom: 'auto' });
      return;
    }
    const width = host.offsetWidth || 380;
    const height = host.offsetHeight || 44;
    const maxLeft = Math.max(8, scope.innerWidth - width - 8);
    const maxTop = Math.max(8, scope.innerHeight - height - 8);
    placement.left = Math.min(Math.max(8, placement.left), maxLeft);
    placement.top = Math.min(Math.max(8, placement.top), maxTop);
    setHostStyle({
      top: placement.top + 'px',
      left: placement.left + 'px',
      right: 'auto',
      bottom: 'auto'
    });
  };
  applyPlacement();

  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = PANEL_CSS;
  const template = document.createElement('template');
  template.innerHTML = PANEL_HTML;
  root.append(style, template.content.cloneNode(true));

  const find = (role) => root.querySelector('[data-role="' + role + '"]');
  const panel = find('panel');
  const head = find('head');
  const toggle = find('toggle');
  const toggleGlyph = find('toggle-glyph');
  const miniTitle = find('mini-title');
  const badge = find('badge');
  const titleNode = find('title');
  const noteNode = find('note');
  const sketchNode = find('sketch');
  const rulesNode = find('rules');
  const statusNode = find('status');
  const targetNode = find('target');
  const actionsNode = find('actions');

  if (spec.testAttribute) panel.setAttribute(spec.testAttribute, 'true');
  find('eyebrow').textContent = spec.eyebrow || '';
  badge.textContent = spec.badge || '';
  badge.setAttribute('data-tone', spec.badgeTone || 'accent');
  titleNode.textContent = spec.title || '';
  miniTitle.textContent = spec.title || '';
  noteNode.textContent = spec.note || '';
  renderSketch(spec.sketch, sketchNode);

  for (const rule of spec.rules || []) {
    const line = document.createElement('div');
    line.className = 'rule';
    line.setAttribute('data-tone', rule.tone);
    const label = document.createElement('b');
    label.textContent = rule.label;
    line.append(label, ' ' + rule.text);
    rulesNode.appendChild(line);
  }

  const progressNode = find('progress');
  const tilesNode = find('tiles');
  const streamNode = find('stream');
  const sheetNode = find('sheet');
  const logNode = find('log');
  const toolsNode = find('tools');

  const setStatus = (text, tone) => {
    statusNode.textContent = text || '';
    statusNode.setAttribute('data-tone', tone || 'muted');
  };

  const METER_CELLS = 44;

  const caption = (label, trailing) => {
    const node = document.createElement('div');
    node.className = 'cap';
    const text = document.createElement('span');
    text.textContent = label;
    node.appendChild(text);
    if (trailing) {
      const value = document.createElement('b');
      value.textContent = trailing;
      node.appendChild(value);
    }
    return node;
  };

  const setMonitor = (state) => {
    if (!state) return;
    badge.textContent = state.badge || '';
    badge.setAttribute('data-tone', state.badgeTone || 'accent');
    titleNode.textContent = state.title || '';
    miniTitle.textContent = state.title || '';
    noteNode.textContent = state.note || '';

    const percent = state.total > 0 ? Math.round((state.processed / state.total) * 100) : 0;
    progressNode.textContent = '';
    const head = document.createElement('div');
    head.className = 'progress-head';
    const counter = document.createElement('b');
    counter.textContent = state.processed + ' / ' + state.total + ' conversations';
    const messages = document.createElement('span');
    messages.textContent = state.messages + ' msgs';
    const percentLabel = document.createElement('span');
    percentLabel.className = 'pct';
    percentLabel.textContent = percent + '%';
    head.append(counter, messages, percentLabel);

    const meter = document.createElement('div');
    meter.className = 'meter';
    meter.setAttribute('data-state', state.trackState || 'running');
    const litCells = Math.round((percent / 100) * METER_CELLS);
    for (let index = 0; index < METER_CELLS; index += 1) {
      const cell = document.createElement('i');
      if (index < litCells) cell.setAttribute('data-on', 'true');
      if (index === litCells - 1) cell.setAttribute('data-head', 'true');
      meter.appendChild(cell);
    }
    progressNode.append(head, meter);

    tilesNode.textContent = '';
    for (const tile of state.tiles || []) {
      const box = document.createElement('div');
      box.className = 'tile';
      if (tile.tone) box.setAttribute('data-tone', tile.tone);
      const value = document.createElement('b');
      value.textContent = String(tile.value);
      const label = document.createElement('span');
      label.textContent = tile.label;
      box.append(value, label);
      tilesNode.appendChild(box);
    }

    streamNode.textContent = '';
    if (state.stream && state.stream.length > 0) {
      const header = caption('Capturing', state.streamCount ? state.streamCount + ' in this chat' : '');
      const dot = document.createElement('i');
      dot.className = 'live-dot';
      if (state.trackState === 'running') header.insertBefore(dot, header.firstChild);
      const body = document.createElement('div');
      body.className = 'stream-body';
      for (const message of state.stream) {
        const row = document.createElement('div');
        row.className = 'stream-row';
        row.setAttribute('data-role', message.role);
        const time = document.createElement('time');
        time.textContent = message.time;
        const who = document.createElement('span');
        who.className = 'who';
        who.textContent = message.role;
        const text = document.createElement('span');
        text.className = 'msg';
        text.textContent = message.text;
        row.append(time, who, text);
        body.appendChild(row);
      }
      streamNode.append(header, body);
    }

    sheetNode.textContent = '';
    if (state.sheet) {
      const file = document.createElement('span');
      file.className = 'file';
      file.textContent = state.sheet.file;
      const when = document.createElement('span');
      when.className = 'when';
      when.textContent = state.sheet.when;
      const detail = document.createElement('span');
      detail.className = 'detail';
      detail.textContent = state.sheet.detail;
      sheetNode.append(file, when, detail);
    }

    logNode.textContent = '';
    if (state.logs && state.logs.length > 0) {
      const body = document.createElement('div');
      body.className = 'log-body';
      for (const entry of state.logs) {
        const line = document.createElement('div');
        line.className = 'log-line';
        line.setAttribute('data-level', entry.level);
        const time = document.createElement('time');
        time.textContent = entry.time;
        const message = document.createElement('span');
        message.textContent = entry.message;
        line.append(time, message);
        body.appendChild(line);
      }
      logNode.append(caption('Log'), body);
      body.scrollTop = body.scrollHeight;
    }

    setStatus(state.status || '', state.statusTone || 'muted');
  };
  const setTarget = (text) => {
    targetNode.textContent = text || '';
  };
  setStatus(spec.status || '', 'muted');

  const runAction = (action) => {
    if (typeof spec.onAction === 'function') spec.onAction(action);
  };
  const addTool = (label, handler) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.setAttribute('data-kind', 'ghost');
    button.setAttribute('aria-pressed', 'false');
    button.textContent = label;
    button.addEventListener('click', () => handler(button));
    toolsNode.appendChild(button);
    return button;
  };
  for (const definition of spec.buttons || []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.setAttribute('data-kind', definition.kind || 'secondary');
    button.setAttribute('data-action', definition.action);
    button.textContent = definition.label;
    button.addEventListener('click', () => runAction(definition.action));
    actionsNode.appendChild(button);
  }

  const setMinimized = (next) => {
    placement.minimized = next === true;
    panel.classList.toggle('is-min', placement.minimized);
    panel.setAttribute('data-minimized', placement.minimized ? 'true' : 'false');
    toggle.setAttribute('aria-label', placement.minimized ? 'Expand panel' : 'Minimize panel');
    toggleGlyph.textContent = placement.minimized ? '+' : '\\u2212';
    setHostStyle({ width: placement.minimized ? 'auto' : PANEL_WIDTH });
    scope.requestAnimationFrame(() => applyPlacement());
  };
  setMinimized(placement.minimized === true);
  toggle.addEventListener('click', () => setMinimized(!placement.minimized));

  let drag = null;
  head.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    if (event.target && event.target.closest && event.target.closest('.icon')) return;
    const rect = host.getBoundingClientRect();
    drag = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top
    };
    head.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  head.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    placement.left = event.clientX - drag.offsetX;
    placement.top = event.clientY - drag.offsetY;
    applyPlacement();
  });
  const endDrag = () => {
    if (!drag) return;
    if (head.hasPointerCapture(drag.pointerId)) head.releasePointerCapture(drag.pointerId);
    drag = null;
  };
  head.addEventListener('pointerup', endDrag);
  head.addEventListener('pointercancel', endDrag);
  head.addEventListener('dblclick', () => setMinimized(!placement.minimized));

  const onResize = () => applyPlacement();
  scope.addEventListener('resize', onResize);

  const destroy = () => {
    scope.removeEventListener('resize', onResize);
    host.remove();
  };

  document.body.appendChild(host);
  return {
    host,
    panel,
    root,
    find,
    setStatus,
    setTarget,
    setMonitor,
    setMinimized,
    addTool,
    destroy
  };
};
`;

const dialogScript = `
(spec) => new Promise((resolve) => {
${overlayShellSource}
  const highlighted = [];
  if (spec.selector) {
    try {
      for (const element of document.querySelectorAll(spec.selector)) {
        highlighted.push({
          element,
          outline: element.style.outline,
          offset: element.style.outlineOffset
        });
      }
    } catch (error) {
    }
  }
  const restoreHighlight = () => {
    for (const item of highlighted) {
      item.element.style.outline = item.outline;
      item.element.style.outlineOffset = item.offset;
    }
  };
  const paintHighlight = () => {
    for (const item of highlighted) {
      item.element.style.outline = '3px dashed #22d3ee';
      item.element.style.outlineOffset = '2px';
    }
  };
  paintHighlight();

  const panel = createIntertelPanel({
    testAttribute: spec.testAttribute,
    eyebrow: spec.eyebrow,
    badge: spec.badge,
    badgeTone: spec.badgeTone,
    title: spec.title,
    note: spec.note,
    status: spec.status,
    sketch: spec.sketch,
    rules: [],
    buttons: spec.buttons,
    onAction: (action) => {
      restoreHighlight();
      panel.destroy();
      resolve(action);
    }
  });

  if (highlighted.length > 0) {
    let visible = true;
    panel.addTool('Unselect highlight', (button) => {
      visible = !visible;
      if (visible) paintHighlight();
      else restoreHighlight();
      button.textContent = visible ? 'Unselect highlight' : 'Show highlight again';
      button.setAttribute('aria-pressed', visible ? 'false' : 'true');
      panel.setStatus(
        visible
          ? highlighted.length + ' element' + (highlighted.length === 1 ? '' : 's') + ' outlined in dashed cyan.'
          : 'Outlines cleared from the screen. The saved selection is unchanged.',
        visible ? 'muted' : 'warn'
      );
    });
  }
})
`;

const SUBMIT_BINDING = '__intertelOverlaySubmit';

const promptScript = `
(spec) => {
${overlayShellSource}
  const scope = globalThis;
  const panel = createIntertelPanel({
    testAttribute: spec.testAttribute,
    eyebrow: spec.eyebrow,
    badge: spec.badge,
    badgeTone: spec.badgeTone,
    title: spec.title,
    note: spec.note,
    status: spec.status,
    sketch: spec.sketch,
    rules: [],
    buttons: spec.buttons,
    onAction: (action) => {
      panel.destroy();
      if (typeof scope.${SUBMIT_BINDING} === 'function') scope.${SUBMIT_BINDING}(action);
    }
  });
}
`;

const MONITOR_GLOBAL = '__intertelExportMonitor';

const dismissScript = `
(() => {
  for (const host of document.querySelectorAll('[${OVERLAY_HOST_ATTRIBUTE}]')) host.remove();
  delete globalThis.${MONITOR_GLOBAL};
})()
`;

function panelArgument(
  options: OverlayDialogOptions,
  testAttribute: string,
): Record<string, unknown> {
  return {
    testAttribute,
    eyebrow: options.eyebrow ?? 'Intertel Exporter',
    badge: options.badge ?? '',
    badgeTone: options.badgeTone ?? 'accent',
    title: options.title,
    note: options.note ?? '',
    status: options.status ?? '',
    sketch: options.sketch ?? [],
    buttons: options.buttons,
    selector: options.selector ?? null,
  };
}

export async function showOverlayDialog<TAction extends string>(
  page: Page,
  options: OverlayDialogOptions<TAction>,
  testAttribute = 'data-intertel-calibration-dialog',
): Promise<TAction> {
  const argument = JSON.stringify(panelArgument(options, testAttribute));
  return page.evaluate<TAction>(`(${dialogScript})(${argument})`);
}

const submitHandlers = new WeakMap<Page, (action: string) => void>();

async function ensureSubmitBinding(page: Page): Promise<void> {
  if (submitHandlers.has(page)) return;
  submitHandlers.set(page, () => undefined);
  await page.exposeFunction(SUBMIT_BINDING, (action: string) => {
    submitHandlers.get(page)?.(action);
  });
}

export async function openPersistentPrompt<TAction extends string>(
  page: Page,
  options: OverlayPanelOptions<TAction>,
): Promise<OverlayPromptHandle<TAction>> {
  await ensureSubmitBinding(page);
  let settle: (action: TAction) => void = () => undefined;
  const action = new Promise<TAction>((resolve) => {
    settle = resolve;
  });
  submitHandlers.set(page, (value) => settle(value as TAction));

  const argument = JSON.stringify(panelArgument(options, 'data-intertel-prompt'));
  const source = `(${promptScript})(${argument})`;
  const mount = async () => page.evaluate(source).catch(() => undefined);
  await mount();
  const remount = (): void => {
    void mount();
  };
  page.on('domcontentloaded', remount);

  return {
    action,
    dismiss: async () => {
      page.off('domcontentloaded', remount);
      submitHandlers.set(page, () => undefined);
      await page.evaluate(dismissScript).catch(() => undefined);
    },
  };
}

export type ExportLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface ExportLogEntry {
  time: string;
  level: ExportLogLevel;
  message: string;
}

export interface ExportStreamEntry {
  time: string;
  role: string;
  text: string;
}

export interface ExportMonitorState {
  badge: string;
  badgeTone: OverlayBadgeTone;
  title: string;
  note: string;
  status: string;
  statusTone: 'muted' | 'warn';
  trackState: 'running' | 'done' | 'warn' | 'failed';
  processed: number;
  total: number;
  messages: number;
  tiles: Array<{ label: string; value: number | string; tone?: 'good' | 'warn' | 'bad' }>;
  stream: ExportStreamEntry[];
  streamCount: string;
  sheet: { file: string; detail: string; when: string } | null;
  logs: ExportLogEntry[];
}

export interface ExportMonitorHandle {
  update: (patch: Partial<ExportMonitorState>) => Promise<void>;
  dismiss: () => Promise<void>;
}

const monitorMountScript = `
(spec) => {
${overlayShellSource}
  const scope = globalThis;
  const panel = createIntertelPanel({
    testAttribute: spec.testAttribute,
    eyebrow: 'Export',
    badge: spec.state.badge,
    badgeTone: spec.state.badgeTone,
    title: spec.state.title,
    rules: [],
    buttons: []
  });
  panel.setMonitor(spec.state);
  scope.${MONITOR_GLOBAL} = { update: (state) => panel.setMonitor(state) };
}
`;

const monitorUpdateScript = `
(state) => {
  const monitor = globalThis.${MONITOR_GLOBAL};
  if (!monitor) return false;
  monitor.update(state);
  return true;
}
`;

export async function openExportMonitor(
  page: Page,
  initial: ExportMonitorState,
): Promise<ExportMonitorHandle> {
  let state = initial;
  let scheduled: NodeJS.Timeout | null = null;
  let dismissed = false;

  const mount = async (): Promise<void> => {
    const argument = JSON.stringify({ testAttribute: 'data-intertel-export-monitor', state });
    await page.evaluate(`(${monitorMountScript})(${argument})`).catch(() => undefined);
  };
  const paint = async (): Promise<void> => {
    if (dismissed) return;
    const applied = await page
      .evaluate<boolean>(`(${monitorUpdateScript})(${JSON.stringify(state)})`)
      .catch(() => false);
    if (!applied) await mount();
  };

  await mount();
  const remount = (): void => {
    if (!dismissed) void mount();
  };
  page.on('domcontentloaded', remount);

  return {
    update: async (patch) => {
      state = { ...state, ...patch };
      if (scheduled || dismissed) return;
      scheduled = setTimeout(() => {
        scheduled = null;
        void paint();
      }, 80);
    },
    dismiss: async () => {
      dismissed = true;
      if (scheduled) clearTimeout(scheduled);
      page.off('domcontentloaded', remount);
      await page.evaluate(dismissScript).catch(() => undefined);
    },
  };
}

const MARK_ATTRIBUTE = 'data-intertel-exporting';
const CAPTURE_STYLE_ID = 'intertel-capture-style';
const MARK_TRACKER = '__intertelExportMark';

const clearMarkScript = `
(() => {
  for (const element of document.querySelectorAll('[data-intertel-captured]')) {
    element.removeAttribute('data-intertel-captured');
  }
  const style = document.getElementById('${CAPTURE_STYLE_ID}');
  if (style) style.remove();
  if (globalThis.${MARK_TRACKER}) globalThis.${MARK_TRACKER}();
  for (const element of document.querySelectorAll('[${MARK_ATTRIBUTE}]')) {
    element.removeAttribute('${MARK_ATTRIBUTE}');
  }
})()
`;

const trackMarkScript = `
(spec) => {
${helpersSource}
${cardIdentitySource}
  if (globalThis.${MARK_TRACKER}) globalThis.${MARK_TRACKER}();
  const wantedName = normalizeIdentity(spec.contactName);
  const wantedPreview = normalizeIdentity(spec.previewText);

  const findRow = () => {
    const listMatch = visibleMatches(document.body, spec.listSelectors);
    if (!listMatch) return null;
    const cardMatch = visibleMatches(listMatch.nodes[0], spec.cardSelectors);
    if (!cardMatch) return null;
    const seen = new Map();
    let best = null;
    for (const card of cardMatch.nodes) {
      const identity = cardIdentity(card, spec.titleSelectors);
      const name = normalizeIdentity(identity.name);
      const occurrence = seen.get(name) || 0;
      seen.set(name, occurrence + 1);
      if (!wantedName || name !== wantedName) continue;
      const previewMatches =
        Boolean(wantedPreview) && normalizeIdentity(identity.preview) === wantedPreview;
      const occurrenceMatches = occurrence === spec.occurrence;
      const score = previewMatches && occurrenceMatches ? 3 : previewMatches ? 2 : occurrenceMatches ? 1 : 0;
      if (!best || score > best.score) best = { node: card, score: score };
    }
    return best ? best.node : null;
  };

  const host = document.createElement('div');
  host.setAttribute('data-intertel-export-frame', '');
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:2147483646;pointer-events:none';
  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent =
    '.frame{position:fixed;box-sizing:border-box;border:2px solid #f2b705;' +
    'background:rgba(242,183,5,.16);box-shadow:0 0 0 1px rgba(0,0,0,.35),0 6px 18px rgba(0,0,0,.28);' +
    'transition:opacity 120ms linear;pointer-events:none}' +
    '.tag{position:absolute;top:0;left:0;transform:translateY(-100%);display:flex;align-items:center;' +
    'gap:6px;padding:3px 8px;background:#f2b705;color:#241c00;' +
    "font:600 10px/1.35 ui-monospace,'Cascadia Mono','Consolas',monospace;letter-spacing:.09em;" +
    'white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis}' +
    '.bars{display:inline-flex;gap:2px}' +
    '.bars i{width:2px;height:8px;background:#241c00;opacity:.28;animation:intertel-mark 1s steps(1) infinite}' +
    '.bars i:nth-child(2){animation-delay:.16s}.bars i:nth-child(3){animation-delay:.32s}' +
    '@keyframes intertel-mark{0%,40%{opacity:1}41%,100%{opacity:.28}}' +
    '@media (prefers-reduced-motion: reduce){.bars i{animation:none;opacity:1}}';
  const frame = document.createElement('div');
  frame.className = 'frame';
  const tag = document.createElement('div');
  tag.className = 'tag';
  const bars = document.createElement('span');
  bars.className = 'bars';
  bars.innerHTML = '<i></i><i></i><i></i>';
  const caption = document.createElement('span');
  caption.textContent = spec.label;
  tag.appendChild(bars);
  tag.appendChild(caption);
  frame.appendChild(tag);
  root.appendChild(style);
  root.appendChild(frame);
  document.body.appendChild(host);

  let target = findRow();
  if (target) {
    target.setAttribute('${MARK_ATTRIBUTE}', 'true');
    target.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  }

  let frameRequest = 0;
  const paint = () => {
    if (!target || !target.isConnected) {
      // The list re-rendered and replaced the row; find it again by identity.
      target = findRow();
      if (target) target.setAttribute('${MARK_ATTRIBUTE}', 'true');
    }
    if (!target) {
      frame.style.opacity = '0';
    } else {
      const rect = target.getBoundingClientRect();
      const offscreen =
        rect.bottom <= 0 ||
        rect.top >= globalThis.innerHeight ||
        rect.right <= 0 ||
        rect.left >= globalThis.innerWidth;
      frame.style.opacity = offscreen || (!rect.width && !rect.height) ? '0' : '1';
      frame.style.left = rect.left + 'px';
      frame.style.top = rect.top + 'px';
      frame.style.width = rect.width + 'px';
      frame.style.height = rect.height + 'px';
      const clipped = rect.top < 22;
      tag.style.top = clipped ? '100%' : '0';
      tag.style.transform = clipped ? 'translateY(0)' : 'translateY(-100%)';
    }
    frameRequest = globalThis.requestAnimationFrame(paint);
  };
  paint();

  globalThis.${MARK_TRACKER} = () => {
    globalThis.cancelAnimationFrame(frameRequest);
    host.remove();
    for (const element of document.querySelectorAll('[${MARK_ATTRIBUTE}]')) {
      element.removeAttribute('${MARK_ATTRIBUTE}');
    }
    delete globalThis.${MARK_TRACKER};
  };
  return Boolean(target);
}
`;

const flashCapturedScript = `
(spec) => {
${helpersSource}
  const firstMatch = (scope, selectorList) => {
    const match = visibleMatches(scope, selectorList);
    return match ? match.nodes : null;
  };
  if (!document.getElementById('${CAPTURE_STYLE_ID}')) {
    const style = document.createElement('style');
    style.id = '${CAPTURE_STYLE_ID}';
    style.textContent =
      '@keyframes intertel-capture{0%{background-color:rgba(79,141,247,.26);box-shadow:inset 3px 0 0 #4f8df7}' +
      '100%{background-color:transparent;box-shadow:inset 3px 0 0 transparent}}' +
      '[data-intertel-captured]{animation:intertel-capture 900ms ease-out}' +
      '@media (prefers-reduced-motion: reduce){[data-intertel-captured]{animation:none}}';
    document.head.appendChild(style);
  }
  const history = firstMatch(document.body, spec.historySelectors);
  if (!history) return 0;
  const rows = firstMatch(history[0], spec.rowSelectors);
  if (!rows) return 0;
  for (const row of rows) {
    row.removeAttribute('data-intertel-captured');
    void row.offsetWidth;
    row.setAttribute('data-intertel-captured', '');
  }
  setTimeout(() => {
    for (const row of rows) row.removeAttribute('data-intertel-captured');
  }, 900);
  return rows.length;
}
`;

export async function flashCapturedMessages(page: Page, selectors: SelectorConfig): Promise<void> {
  const spec = JSON.stringify({
    historySelectors: selectors.messageHistory,
    rowSelectors: selectors.messageRow,
  });
  await page.evaluate(`(${flashCapturedScript})(${spec})`).catch(() => undefined);
}

export async function clearExportMark(page: Page): Promise<void> {
  await page.evaluate(clearMarkScript).catch(() => undefined);
}

export async function markExportTarget(
  page: Page,
  target: Pick<DiscoveredConversation, 'contactName' | 'previewText' | 'occurrence'>,
  selectors: SelectorConfig,
  label?: string,
): Promise<void> {
  await clearExportMark(page);
  if (!target.contactName) return;
  const spec = JSON.stringify({
    listSelectors: selectors.conversationList,
    cardSelectors: selectors.conversationCard,
    titleSelectors: selectors.conversationTitle,
    contactName: target.contactName,
    previewText: target.previewText,
    occurrence: target.occurrence,
    label: (label ?? 'EXPORTING').replace(/\s+/g, ' ').trim().slice(0, 70).toUpperCase(),
  });
  await page.evaluate(`(${trackMarkScript})(${spec})`).catch(() => undefined);
}
