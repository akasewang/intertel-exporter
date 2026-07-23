import path from 'node:path';
import type { Page } from 'playwright';
import type { AppConfig } from '../config.js';
import type { Logger } from '../logger.js';
import {
  openPersistentPrompt,
  overlayShellSource,
  showOverlayDialog,
  type OverlayButton,
  type SketchNode,
} from '../browser/overlay.js';
import { selectorConfigSchema, type SelectorConfig, type SelectorKey } from '../types.js';
import { atomicWriteJson, ensureDirectory } from '../utils/files.js';
import { nowIso } from '../utils/time.js';
import { classifyChannel, readVisibleChannelEvidence } from './channel-detector.js';

export interface CalibrationTarget {
  key: SelectorKey;
  title: string;
  click: string;
  avoid: string;
  /** Miniature diagram of the region, drawn inside the guidance panel. */
  sketch: SketchNode[];
  optional?: boolean;
}

// Small builders keep the calibration diagrams below readable.
const frame = (
  label: string,
  children: SketchNode[],
  extra: Partial<SketchNode> = {},
): SketchNode => ({ kind: 'frame', label, children, ...extra });
const row = (children: SketchNode[], extra: Partial<SketchNode> = {}): SketchNode => ({
  kind: 'row',
  children,
  ...extra,
});
const stack = (children: SketchNode[], extra: Partial<SketchNode> = {}): SketchNode => ({
  kind: 'stack',
  children,
  ...extra,
});
const bubble = (children: SketchNode[], extra: Partial<SketchNode> = {}): SketchNode => ({
  kind: 'bubble',
  children,
  ...extra,
});
const text = (label: string, extra: Partial<SketchNode> = {}): SketchNode => ({
  kind: 'text',
  label,
  ...extra,
});
const chip = (label: string, extra: Partial<SketchNode> = {}): SketchNode => ({
  kind: 'chip',
  label,
  ...extra,
});
const line = (width: SketchNode['width'] = 'md', extra: Partial<SketchNode> = {}): SketchNode => ({
  kind: 'line',
  width,
  ...extra,
});
const avatar = (): SketchNode => ({ kind: 'avatar' });
/** An avatar plus the two text lines of a conversation row. */
const contactRow = (extra: Partial<SketchNode> = {}): SketchNode =>
  row([avatar(), stack([line('lg'), line('sm')])], extra);
/** A short exchange used to fill the message side of a diagram. */
const conversationExtract = (): SketchNode[] => [
  bubble([line('full')]),
  bubble([line('lg')], { align: 'end' }),
  bubble([line('md')]),
];

export const targets: CalibrationTarget[] = [
  {
    key: 'currentChannel',
    title: 'Selected Facebook inbox',
    click: 'Click the Facebook/Messenger tab, label, or icon that shows this inbox is selected.',
    avoid: 'Do not click an unread-number badge or an individual conversation.',
    sketch: [
      frame('Channel bar', [
        row([chip('Facebook', { target: true }), chip('WhatsApp', { muted: true })]),
      ]),
    ],
  },
  {
    key: 'conversationList',
    title: 'Entire conversation-list panel',
    click:
      'Click anywhere on a conversation row. The orange outline will automatically expand to the entire list panel.',
    avoid: 'Do not click outside the conversation list or on the “load more” button.',
    sketch: [
      frame(
        'Inbox',
        [
          frame('Conversation list', [contactRow(), contactRow(), contactRow()], { target: true }),
          frame('Open chat', conversationExtract(), { muted: true }),
        ],
        { direction: 'row' },
      ),
    ],
  },
  {
    key: 'conversationCard',
    title: 'One complete conversation row',
    click: 'Hover until the orange outline surrounds one whole row, then click that row.',
    avoid: 'Do not click only the name, avatar, unread badge, or preview text.',
    sketch: [
      frame('Conversation list', [
        contactRow({ muted: true }),
        contactRow({ target: true }),
        contactRow({ muted: true }),
      ]),
    ],
  },
  {
    key: 'loadMoreConversations',
    title: 'Load more conversations control',
    click:
      'Scroll to the bottom of the conversation list and click the Load more conversations button or link.',
    avoid: 'Do not click a conversation row. Skip only when this control does not exist.',
    sketch: [
      frame('Conversation list', [
        contactRow({ muted: true }),
        contactRow({ muted: true }),
        row([chip('Load more conversations', { target: true })]),
      ]),
    ],
    optional: true,
  },
  {
    key: 'conversationTitle',
    title: 'Open conversation title',
    click: 'Click the contact/customer name in the header of the conversation currently open.',
    avoid: 'Do not click a name in the conversation list on the left.',
    sketch: [
      frame('Open chat', [row([text('Contact name', { target: true })]), ...conversationExtract()]),
    ],
  },
  {
    key: 'channelIndicator',
    title: 'Open conversation’s Facebook indicator',
    click: 'Click the Facebook/Messenger icon or label belonging to the open conversation.',
    avoid: 'Do not click the whole active conversation row or a number badge.',
    sketch: [
      frame('Open chat header', [
        row([
          text('Contact name', { muted: true, grow: true }),
          chip('Facebook', { target: true }),
        ]),
      ]),
    ],
  },
  {
    key: 'messageHistory',
    title: 'Entire message-history panel',
    click:
      'Click any existing message bubble. The orange outline will automatically expand to the entire message-history panel.',
    avoid: 'Do not click the reply composer or anything outside the message history.',
    sketch: [
      frame('Open chat', [
        frame('Message history', conversationExtract(), { target: true }),
        row([text('Reply composer — not this', { grow: true })], { muted: true }),
      ]),
    ],
  },
  {
    key: 'messageRow',
    title: 'One complete message bubble/row',
    click: 'Hover until the orange outline surrounds the whole message, then click it.',
    avoid: 'Do not click only the words inside the message.',
    sketch: [
      frame('Message history', [
        bubble([line('md')], { muted: true }),
        bubble([text('Agent · 10:42', { muted: true }), line('full'), line('lg')], {
          target: true,
        }),
        bubble([line('md')], { muted: true }),
      ]),
    ],
  },
  {
    key: 'messageText',
    title: 'Text inside a message',
    click: 'Click directly on the words inside one normal message bubble.',
    avoid: 'Do not click the bubble border, sender, timestamp, or attachment.',
    sketch: [
      frame('Message bubble', [
        bubble([
          text('Contact · 10:42', { muted: true }),
          text('“Example chat message…”', { target: true }),
        ]),
      ]),
    ],
  },
  {
    key: 'messageTimestamp',
    title: 'Message date/time',
    click: 'Click the date or time displayed for one message.',
    avoid: 'Do not click the conversation’s last-activity time in the list.',
    sketch: [
      frame('Message bubble', [
        bubble([
          row([text('Contact', { muted: true, grow: true }), text('10:42', { target: true })]),
          line('lg', { muted: true }),
        ]),
      ]),
    ],
    optional: true,
  },
  {
    key: 'messageSender',
    title: 'Message sender name',
    click: 'Click the sender/agent name displayed on one message.',
    avoid: 'Do not click the contact name in the chat header.',
    sketch: [
      frame('Message bubble', [
        bubble([
          row([text('Agent name', { target: true }), text('10:42', { muted: true })]),
          line('lg', { muted: true }),
        ]),
      ]),
    ],
    optional: true,
  },
  {
    key: 'attachment',
    title: 'Message attachment',
    click: 'Click an image, file, audio, video, or attachment link inside a message.',
    avoid: 'Do not upload a file or click the reply composer’s attachment button.',
    sketch: [
      frame('Message bubble', [
        bubble([line('lg', { muted: true }), chip('📎 attachment.pdf', { target: true })]),
      ]),
    ],
    optional: true,
  },
  {
    key: 'conversationStatus',
    title: 'Conversation status',
    click: 'Click the visible Open, Closed, Pending, or equivalent status value.',
    avoid: 'Do not change the status—only select its currently displayed label.',
    sketch: [
      frame('Conversation details', [
        row([text('Status', { muted: true, grow: true }), chip('Open', { target: true })]),
        row([text('Assigned', { muted: true, grow: true }), text('Agent', { muted: true })], {
          muted: true,
        }),
      ]),
    ],
    optional: true,
  },
  {
    key: 'assignedAgent',
    title: 'Assigned agent',
    click: 'Click the currently displayed assigned-agent name.',
    avoid: 'Do not open the assignment menu or select a different agent.',
    sketch: [
      frame('Conversation details', [
        row([text('Status', { muted: true, grow: true }), chip('Open', { muted: true })], {
          muted: true,
        }),
        row([text('Assigned', { muted: true, grow: true }), text('Agent', { target: true })]),
      ]),
    ],
    optional: true,
  },
  {
    key: 'team',
    title: 'Assigned team',
    click: 'Click the currently displayed team name.',
    avoid: 'Do not open or change the team selector.',
    sketch: [
      frame('Conversation details', [
        row([text('Assigned', { muted: true, grow: true }), text('Agent', { muted: true })], {
          muted: true,
        }),
        row([text('Team', { muted: true, grow: true }), text('Support', { target: true })]),
      ]),
    ],
    optional: true,
  },
  {
    key: 'labels',
    title: 'One conversation label/tag',
    click: 'Click one existing label/tag attached to the open conversation.',
    avoid: 'Do not click Add label, remove a label, or create a new label.',
    sketch: [
      frame('Labels', [
        row([
          chip('Lead', { target: true }),
          chip('VIP', { muted: true }),
          chip('+ Add', { muted: true }),
        ]),
      ]),
    ],
    optional: true,
  },
];

export interface CalibrationGuide {
  step: number;
  total: number;
  title: string;
  click: string;
  avoid: string;
  sketch: SketchNode[];
  optional: boolean;
}

export interface PickerResult {
  action: 'select' | 'back' | 'skip';
  selectors: string[];
  count: number;
}

// This must remain a string rather than a function passed to page.evaluate. The tsx/esbuild
// runtime adds a Node-side __name helper to nested functions, which does not exist in the page.
const pickerScript = String.raw`
({ promptText, repeatableTarget, selectionMode, guide, testAttribute }) => new Promise((resolve) => {
${overlayShellSource}
  const scope = globalThis;
  if (scope.__intertelPickerCleanup) scope.__intertelPickerCleanup();

  const buttons = [];
  if (guide.step > 1) buttons.push({ label: '← Back', action: 'back', kind: 'secondary' });
  if (guide.optional) {
    buttons.push({ label: 'Skip this optional step', action: 'skip', kind: 'warning' });
  }

  const panel = createIntertelPanel({
    testAttribute: testAttribute,
    eyebrow: 'Calibration',
    badge:
      'STEP ' + guide.step + ' OF ' + guide.total + (guide.optional ? ' · OPTIONAL' : ' · REQUIRED'),
    badgeTone: guide.optional ? 'optional' : 'accent',
    title: guide.title || promptText,
    sketch: guide.sketch,
    rules: [
      { tone: 'do', label: '✓ CLICK:', text: guide.click || promptText },
      {
        tone: 'dont',
        label: '✕ AVOID:',
        text: guide.avoid || 'Do not click a smaller unrelated child.'
      }
    ],
    status: 'The orange outline marks the hovered target. Click it to capture the selector.',
    buttons: buttons,
    onAction: (action) => finishWithAction(action)
  });

  let previous = null;
  const clearPrevious = () => {
    if (!previous) return;
    previous.element.style.outline = previous.outline;
    previous.element.style.outlineOffset = previous.offset;
    previous = null;
  };
  const clear = () => {
    clearPrevious();
    panel.destroy();
    document.removeEventListener('mouseover', hover, true);
    document.removeEventListener('click', click, true);
    delete scope.__intertelPickerCleanup;
  };
  const finishWithAction = (action) => {
    clear();
    resolve({ action, selectors: [], count: 0 });
  };
  const isPanelEvent = (event) => {
    if (panel.host.contains(event.target)) return true;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    return path.indexOf(panel.host) !== -1;
  };
  const describeElement = (element) => {
    const classes = Array.from(element.classList)
      .slice(0, 2)
      .map((value) => '.' + value)
      .join('');
    const label = element.tagName.toLowerCase() + (element.id ? '#' + element.id : '') + classes;
    return label.length > 92 ? label.slice(0, 92) + '…' : label;
  };
  const resolveTarget = (source) => {
    if (!(source instanceof Element)) return null;
    if (selectionMode === 'interactive-control') {
      return source.closest('button, a, [role="button"]') || source;
    }
    if (selectionMode !== 'scroll-container') return source;
    const ancestors = [];
    let current = source;
    while (current && current !== document.body && current !== document.documentElement) {
      ancestors.push(current);
      current = current.parentElement;
    }
    const scrollable = ancestors.find((element) => {
      const style = globalThis.getComputedStyle(element);
      return (
        /^(auto|scroll|overlay)$/.test(style.overflowY) &&
        element.scrollHeight > element.clientHeight + 1
      );
    });
    if (scrollable) return scrollable;
    const semanticList = ancestors.find((element) =>
      element.matches('ul, ol, [role="list"], [role="log"]')
    );
    if (semanticList) return semanticList;
    const markedContainer = ancestors.find((element) => {
      const marker = [
        element.id,
        element.getAttribute('class'),
        element.getAttribute('data-testid'),
        element.getAttribute('aria-label')
      ]
        .filter(Boolean)
        .join(' ');
      return /conversation-(?:list|panel)|message-(?:list|history|panel)|chat-(?:history|messages)|\bhistory\b/i.test(
        marker
      );
    });
    if (markedContainer) return markedContainer;
    const signatureFor = (element) => {
      const stableClasses = Array.from(element.classList)
        .filter((value) => value.length < 60 && !/\d{4,}|[a-f0-9]{8,}/i.test(value))
        .slice(0, 2)
        .sort()
        .join('.');
      return [
        element.tagName,
        stableClasses,
        element.getAttribute('role') || ''
      ].join(':');
    };
    const repeatedChildrenContainer = ancestors.find((element) => {
      if (element.children.length < 2) return false;
      const directChild = Array.from(element.children).find(
        (child) => child === source || child.contains(source)
      );
      if (!directChild) return false;
      const signature = signatureFor(directChild);
      const matchingSiblings = Array.from(element.children).filter(
        (child) => signatureFor(child) === signature
      ).length;
      const elementRect = element.getBoundingClientRect();
      const childRect = directChild.getBoundingClientRect();
      return (
        matchingSiblings >= 2 &&
        elementRect.height >= Math.max(80, childRect.height * 1.5)
      );
    });
    if (repeatedChildrenContainer) return repeatedChildrenContainer;
    const sourceRect = source.getBoundingClientRect();
    return (
      ancestors.find((element) => {
        const rect = element.getBoundingClientRect();
        return (
          rect.height >= Math.max(120, sourceRect.height * 2) &&
          rect.width >= sourceRect.width &&
          rect.width < globalThis.innerWidth * 0.85 &&
          rect.height < globalThis.innerHeight * 0.95
        );
      }) ||
      source.parentElement ||
      null
    );
  };
  const hover = (event) => {
    if (isPanelEvent(event)) return;
    clearPrevious();
    const target = resolveTarget(event.target);
    if (!target) {
      panel.setTarget('');
      panel.setStatus(
        'Move over another row or message so I can identify the shared panel.',
        'warn'
      );
      return;
    }
    previous = {
      element: target,
      outline: target.style.outline,
      offset: target.style.outlineOffset
    };
    target.style.outline = '3px solid #fca311';
    target.style.outlineOffset = '1px';
    panel.setTarget('Hovering ' + describeElement(target));
  };
  const cssEscape = (value) =>
    globalThis.CSS && globalThis.CSS.escape
      ? globalThis.CSS.escape(value)
      : value.replace(/["\\]/g, '\\$&');
  const selectorCount = (selector) => {
    try {
      return document.querySelectorAll(selector).length;
    } catch (error) {
      return 0;
    }
  };
  const uniquePathFor = (element) => {
    const segments = [];
    let current = element;
    while (
      current instanceof Element &&
      current !== document.documentElement &&
      current !== document.body
    ) {
      if (current.id) {
        const idSelector = '#' + cssEscape(current.id);
        if (selectorCount(idSelector) === 1) {
          segments.unshift(idSelector);
          return segments.join(' > ');
        }
      }
      let segment = current.tagName.toLowerCase();
      const parent = current.parentElement;
      if (parent) {
        const sameTagSiblings = Array.from(parent.children).filter(
          (child) => child.tagName === current.tagName
        );
        if (sameTagSiblings.length > 1) {
          segment += ':nth-of-type(' + (sameTagSiblings.indexOf(current) + 1) + ')';
        }
      }
      segments.unshift(segment);
      const path = segments.join(' > ');
      if (selectorCount(path) === 1) return path;
      current = parent;
    }
    const path = segments.join(' > ');
    return selectorCount(path) === 1 ? path : '';
  };
  const selectorsFor = (element) => {
    const tag = element.tagName.toLowerCase();
    const candidates = [];
    for (const attribute of [
      'data-testid',
      'data-id',
      'data-conversation-id',
      'aria-label',
      'name',
      'href'
    ]) {
      const value = element.getAttribute(attribute);
      if (value && value.length < 300) {
        if (
          repeatableTarget &&
          ['data-testid', 'data-id', 'data-conversation-id', 'href'].includes(attribute)
        ) {
          candidates.push(tag + '[' + attribute + ']');
        } else {
          candidates.push(tag + '[' + attribute + '="' + cssEscape(value) + '"]');
        }
      }
    }
    if (element.id && !repeatableTarget) candidates.push('#' + cssEscape(element.id));
    const role = element.getAttribute('role');
    if (role) candidates.push(tag + '[role="' + cssEscape(role) + '"]');
    const stableClasses = Array.from(element.classList).filter(
      (value) =>
        value.length < 60 &&
        !/\d{4,}|[a-f0-9]{8,}/i.test(value) &&
        !/(^|[-_])(active|selected|current|focus|focused|hover|open|closed|read|unread|left|right|incoming|outgoing|inbound|outbound|first|last|odd|even)([-_]|$)/i.test(
          value
        )
    );
    if (stableClasses.length) {
      for (const value of stableClasses.slice(0, 4)) {
        candidates.push(tag + '.' + cssEscape(value));
      }
      candidates.push(
        tag + '.' + stableClasses.slice(0, 3).map(cssEscape).join('.')
      );
    }
    const unique = Array.from(new Set(candidates));
    if (!repeatableTarget) {
      const uniquelyMatching = unique
        .map((selector, index) => ({
          selector,
          count: selectorCount(selector),
          index
        }))
        .filter((item) => item.count === 1)
        .sort((left, right) => {
          return left.index - right.index;
        })
        .map((item) => item.selector);
      if (uniquelyMatching.length > 0) return uniquelyMatching;
      const uniquePath = uniquePathFor(element);
      return uniquePath ? [uniquePath] : [];
    }
    return unique
      .map((selector, index) => {
        const count = selectorCount(selector);
        return { selector, count, index };
      })
      .sort((left, right) => {
        const leftReusable = left.count >= 2 ? 1 : 0;
        const rightReusable = right.count >= 2 ? 1 : 0;
        if (leftReusable !== rightReusable) return rightReusable - leftReusable;
        if (leftReusable && left.count !== right.count) return left.count - right.count;
        return left.index - right.index;
      })
      .map((item) => item.selector);
  };
  const click = (event) => {
    if (isPanelEvent(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const resolvedTarget = resolveTarget(event.target);
    if (!resolvedTarget) {
      panel.setStatus(
        'I could not identify a shared panel from that click. Try another row or message.',
        'warn'
      );
      return;
    }
    const selectors = selectorsFor(resolvedTarget);
    if (selectors.length === 0) {
      panel.setStatus(
        'That element has no safe reusable selector. Click a semantic parent or child instead.',
        'warn'
      );
      return;
    }
    const count = document.querySelectorAll(selectors[0]).length;
    clear();
    resolve({ action: 'select', selectors, count });
  };
  scope.__intertelPickerCleanup = clear;
  document.addEventListener('mouseover', hover, true);
  document.addEventListener('click', click, true);
})
`;

export async function installPicker(
  page: Page,
  instruction: string,
  repeatable: boolean,
  suppliedGuide?: CalibrationGuide,
  selectionMode: 'direct' | 'scroll-container' | 'interactive-control' = 'direct',
): Promise<PickerResult> {
  const guide: CalibrationGuide = suppliedGuide ?? {
    step: 1,
    total: 1,
    title: instruction,
    click: instruction,
    avoid: 'Do not click a smaller unrelated child element.',
    sketch: [
      frame('Intertel', [row([text('Element to click', { grow: true })], { target: true })]),
    ],
    optional: false,
  };
  const argument = JSON.stringify({
    promptText: instruction,
    repeatableTarget: repeatable,
    selectionMode,
    guide,
    testAttribute: 'data-intertel-calibration-guide',
  });
  return page.evaluate<PickerResult>(`(${pickerScript})(${argument})`);
}

type CalibrationDialogAction = 'start' | 'accept' | 'retry' | 'back' | 'next' | 'clear' | 'finish';

export async function showCalibrationDialog(
  page: Page,
  options: {
    title: string;
    body: string;
    badge?: string;
    buttons: Array<OverlayButton<CalibrationDialogAction>>;
    selector?: string;
  },
): Promise<CalibrationDialogAction> {
  return showOverlayDialog<CalibrationDialogAction>(page, {
    eyebrow: 'Calibration',
    badge: options.badge ?? '',
    title: options.title,
    note: options.body,
    buttons: options.buttons,
    selector: options.selector ?? null,
  });
}

async function findSelectorPreview(
  page: Page,
  selectors: string[],
): Promise<{ selector: string | null; count: number }> {
  for (const selector of selectors) {
    const count = await page
      .locator(selector)
      .count()
      .catch(() => 0);
    if (count > 0) return { selector, count };
  }
  return { selector: selectors[0] ?? null, count: 0 };
}

export async function calibrate(page: Page, config: AppConfig, logger: Logger): Promise<void> {
  const selected = targets.reduce<Record<SelectorKey, string[]>>(
    (result, { key }) => {
      result[key] = [];
      return result;
    },
    {} as Record<SelectorKey, string[]>,
  );
  const visited = new Set<SelectorKey>();
  const screenshotDirectory = path.join(config.screenshotDirectory, 'calibration');
  await ensureDirectory(screenshotDirectory);

  // The operator navigates the application from this card, so it must survive page reloads.
  const startPrompt = await openPersistentPrompt<'start'>(page, {
    eyebrow: 'Calibration',
    badge: 'SETUP',
    title: 'Prepare Intertel for calibration',
    note: '1. Navigate to the Facebook/Messenger inbox.\n2. Open one conversation so its messages are visible.\n3. Click Start calibration.',
    sketch: [
      frame(
        'Expected screen',
        [
          frame('Conversation list', [contactRow(), contactRow(), contactRow()]),
          frame('Open chat', conversationExtract()),
        ],
        { direction: 'row' },
      ),
    ],
    status: 'Drag this card by its header, or minimize it with − to keep working in Intertel.',
    buttons: [{ label: 'Start calibration', action: 'start', kind: 'primary' }],
  });
  await startPrompt.action;
  await startPrompt.dismiss();

  let targetIndex = 0;
  calibrationSteps: while (targetIndex < targets.length) {
    const target = targets[targetIndex]!;
    const guide: CalibrationGuide = {
      step: targetIndex + 1,
      total: targets.length,
      title: target.title,
      click: target.click,
      avoid: target.avoid,
      sketch: target.sketch,
      optional: target.optional === true,
    };
    logger.info(
      { field: target.key, step: guide.step, totalSteps: guide.total },
      `${target.title}: ${target.click}`,
    );
    const repeatable = [
      'conversationCard',
      'messageRow',
      'messageText',
      'messageTimestamp',
      'messageSender',
      'attachment',
      'labels',
    ].includes(target.key);
    let instruction = target.click;
    const selectionMode = ['conversationList', 'messageHistory'].includes(target.key)
      ? 'scroll-container'
      : target.key === 'loadMoreConversations'
        ? 'interactive-control'
        : 'direct';

    if (visited.has(target.key)) {
      const savedSelectors = selected[target.key];
      const preview = await findSelectorPreview(page, savedSelectors);
      const hasSelection = savedSelectors.length > 0;
      const savedState = hasSelection
        ? `${preview.count} matching element${preview.count === 1 ? '' : 's'} from your saved choice ${preview.count === 0 ? 'could not be found on the current screen.' : 'are highlighted with dashed cyan outlines.'}`
        : 'This optional step is currently skipped, so nothing is highlighted.';
      const expectedState = repeatable
        ? 'For this step, several matching items may be correct.'
        : 'For this step, exactly one matching item should be highlighted.';
      const revisitAction = await showCalibrationDialog(page, {
        title: `Current choice: ${target.title}`,
        badge: `STEP ${guide.step} OF ${guide.total} · SAVED`,
        body: `${savedState}\n\n${expectedState}\n\nNext keeps this choice unchanged. Retry lets you replace only this step; all other steps remain saved.${hasSelection ? ' Clear / unselect removes only this step.' : ''}`,
        ...(preview.selector ? { selector: preview.selector } : {}),
        buttons: [
          ...(targetIndex > 0
            ? [{ label: '← Previous step', action: 'back' as const, kind: 'secondary' as const }]
            : []),
          ...(hasSelection
            ? [
                {
                  label: 'Clear / unselect',
                  action: 'clear' as const,
                  kind: 'warning' as const,
                },
              ]
            : []),
          { label: 'Retry only this step', action: 'retry', kind: 'secondary' },
          {
            label: targetIndex === targets.length - 1 ? 'Save calibration' : 'Next step →',
            action: 'next',
            kind: 'primary',
          },
        ],
      });

      if (revisitAction === 'back') {
        targetIndex = Math.max(0, targetIndex - 1);
        continue calibrationSteps;
      }
      if (revisitAction === 'next') {
        targetIndex += 1;
        continue calibrationSteps;
      }
      if (revisitAction === 'clear') {
        selected[target.key] = [];
        if (target.optional) {
          visited.add(target.key);
          continue calibrationSteps;
        }
        visited.delete(target.key);
      }
      // Retry and clearing a required step both enter the picker below. The previous choice is
      // retained during Retry and is replaced only after the operator accepts the new one.
    }

    selectionAttempts: while (true) {
      const picked = await installPicker(
        page,
        instruction,
        repeatable,
        {
          ...guide,
          click: instruction,
        },
        selectionMode,
      );

      if (picked.action === 'back') {
        targetIndex = Math.max(0, targetIndex - 1);
        continue calibrationSteps;
      }
      if (picked.action === 'skip') {
        selected[target.key] = [];
        visited.add(target.key);
        targetIndex += 1;
        continue calibrationSteps;
      }

      if (['currentChannel', 'channelIndicator'].includes(target.key)) {
        const evidence = await readVisibleChannelEvidence(page, picked.selectors);
        const channel = classifyChannel(...evidence);
        if (channel !== 'facebook' && channel !== 'messenger') {
          logger.warn(
            { field: target.key, matchCount: picked.count },
            'That selection does not identify Facebook/Messenger. Select its visible label, icon, tooltip, or semantic parent.',
          );
          instruction =
            'This must identify Facebook or Messenger. Click its visible label, icon, or a surrounding element whose tooltip identifies it.';
          continue selectionAttempts;
        }
      }

      const primarySelector = picked.selectors[0];
      if (!primarySelector) {
        throw new Error(`Calibration did not produce a selector for ${target.key}.`);
      }
      if (!repeatable && picked.count !== 1) {
        logger.warn(
          { field: target.key, matchCount: picked.count },
          'A single-item step matched more than one element; asking the operator to select it again.',
        );
        instruction =
          'That click matched more than one item. Click the exact visible control or label shown in the guide.';
        continue selectionAttempts;
      }
      const expectsMultiple = ['conversationCard', 'messageRow', 'messageText'].includes(
        target.key,
      );
      const multiplicityWarning =
        expectsMultiple && picked.count < 2
          ? '\n\nWarning: this step should normally highlight multiple items. If other rows/messages are visible but not highlighted, choose Retry and click the whole item again.'
          : '';
      const confirmation = await showCalibrationDialog(page, {
        title: `Review: ${target.title}`,
        badge: `STEP ${guide.step} OF ${guide.total} · REVIEW`,
        body: `${picked.count} matching element${picked.count === 1 ? '' : 's'} highlighted with dashed cyan outlines.\n\nKeep this if the highlighted area matches the visual guide. Otherwise retry or go back. Use Unselect highlight to clear the outlines and look at the screen underneath.${multiplicityWarning}`,
        selector: primarySelector,
        buttons: [
          ...(targetIndex > 0
            ? [{ label: '← Previous step', action: 'back' as const, kind: 'secondary' as const }]
            : []),
          ...(target.optional === true
            ? [{ label: 'Clear / unselect', action: 'clear' as const, kind: 'warning' as const }]
            : []),
          { label: 'Discard and retry', action: 'retry', kind: 'warning' },
          { label: 'Keep and go next →', action: 'accept', kind: 'primary' },
        ],
      });

      if (confirmation === 'clear') {
        selected[target.key] = [];
        visited.add(target.key);
        logger.info({ field: target.key }, 'Selection cleared; this optional step stays unset');
        targetIndex += 1;
        continue calibrationSteps;
      }
      if (confirmation === 'retry') {
        instruction = target.click;
        continue selectionAttempts;
      }
      if (confirmation === 'back') {
        targetIndex = Math.max(0, targetIndex - 1);
        continue calibrationSteps;
      }

      selected[target.key] = picked.selectors;
      visited.add(target.key);
      const locator = page.locator(primarySelector).first();
      await locator
        .screenshot({ path: path.join(screenshotDirectory, `${target.key}.png`) })
        .catch(() => undefined);
      logger.info(
        { field: target.key, matchCount: picked.count },
        picked.count >= 2
          ? 'Selector accepted and validated against multiple elements'
          : 'Selector accepted; only one matching element is currently visible',
      );
      targetIndex += 1;
      continue calibrationSteps;
    }
  }

  const selectorConfig: SelectorConfig = selectorConfigSchema.parse({
    version: 1,
    calibratedAt: nowIso(),
    ...selected,
  });
  await atomicWriteJson(config.selectorsPath, selectorConfig, true);
  logger.info({ path: config.selectorsPath }, 'Calibration saved');
  await showCalibrationDialog(page, {
    title: 'Calibration complete',
    badge: 'SAVED',
    body: 'All selections were saved successfully.\n\nYou can now run the three-conversation test export.',
    buttons: [{ label: 'Finish and close browser', action: 'finish', kind: 'primary' }],
  });
}
