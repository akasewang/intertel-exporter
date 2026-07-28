import type { Page } from 'playwright';
import type { DiscoveredConversation, SelectorConfig } from '../types.js';

export interface RawMessageRow {
  stableId: string | null;
  text: string;
  timestampRaw: string | null;
  senderName: string | null;
  metadata: string;
  horizontalRatio: number | null;
  attachmentUrls: string[];
  attachmentNames: string[];
  attachmentTypes: string[];
}

export interface RawConversationCard {
  index: number;
  href: string | null;
  attributes: Record<string, string>;
  visibleMetadata: string;
  contactName: string | null;
  previewText: string | null;
  occurrence: number;
  channelHint: string | null;
}

export interface ConversationCardsResult {
  selector: string | null;
  cards: RawConversationCard[];
  reportedTotal: number | null;
  reportedTotalIsAuthoritative: boolean;
  renderedCardHeight: number;
  listScrollHeight: number;
}

export interface ConversationMetadata {
  title: string | null;
  status: string | null;
  assignedAgent: string | null;
  team: string | null;
  labels: string[];
}

export const helpersSource = `
  const isVisible = (node) => {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (!rect.width && !rect.height) return false;
    const style = globalThis.getComputedStyle(node);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  const visibleMatches = (scope, selectorList) => {
    for (const selector of selectorList || []) {
      let found = [];
      try {
        if (scope.matches && scope.matches(selector)) {
          found.push(scope);
        }
        const descendants = scope.querySelectorAll(selector);
        for (let i = 0; i < descendants.length; i++) found.push(descendants[i]);
      } catch (error) {
        continue;
      }
      const nodes = [];
      for (const node of found) if (isVisible(node)) nodes.push(node);
      if (nodes.length > 0) return { selector, nodes };
    }
    return null;
  };
  const attributeText = (node, attributes) => {
    for (const attribute of attributes || []) {
      const value = node.getAttribute(attribute);
      if (value && value.trim()) return value.trim();
    }
    return null;
  };
  const readText = (scope, selectorList, preferred) => {
    const match = visibleMatches(scope, selectorList);
    if (!match) return null;
    const node = match.nodes[0];
    const preferredValue = attributeText(node, preferred);
    if (preferredValue) return preferredValue;
    const text = node.innerText ? node.innerText.trim() : '';
    if (text) return text;
    return attributeText(node, ['aria-label', 'title', 'data-tooltip']);
  };
  const readAttachments = (scope, selectorList) => {
    const match = visibleMatches(scope, selectorList);
    const urls = [];
    const names = [];
    const types = [];
    if (!match) return { urls, names, types };
    for (const node of match.nodes) {
      const anchor = node.closest('a') || node.querySelector('a');
      const media = node.matches('img,video,audio') ? node : node.querySelector('img,video,audio');
      const rawUrl =
        (anchor && anchor.getAttribute('href')) ||
        (media && media.getAttribute('src')) ||
        node.getAttribute('data-url') ||
        '';
      let url = rawUrl;
      try {
        if (rawUrl) url = new URL(rawUrl, document.baseURI).href;
      } catch (error) {
      }
      let urlName = '';
      try {
        urlName = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
      } catch (error) {
      }
      const name =
        (anchor && anchor.getAttribute('download')) ||
        (media && media.getAttribute('alt')) ||
        node.getAttribute('aria-label') ||
        urlName;
      if (url && urls.indexOf(url) === -1) urls.push(url);
      if (name && names.indexOf(name) === -1) names.push(name);
      types.push(media ? media.tagName.toLowerCase() : anchor ? 'file' : 'unknown');
    }
    return { urls, names, types };
  };
`;

const ROW_TARGET_ATTRIBUTE = 'data-intertel-row-target';

export const cardIdentitySource = `
  const timeLike = (value) => {
    const text = (value || '').trim().toLowerCase();
    if (!text) return true;
    if (/^\\d+$/.test(text)) return true;
    if (/^\\d{1,2}[:.]\\d{2}(\\s*(am|pm|a\\.m\\.|p\\.m\\.))?$/.test(text)) return true;
    if (/^\\d{1,2}[/-]\\d{1,2}([/-]\\d{2,4})?$/.test(text)) return true;
    if (/^(hace|ago|just now|ahora|ayer|yesterday|hoy|today|now)\\b/.test(text)) return true;
    if (
      /^\\d+\\s*(s|m|h|d|w|min|mins|minutos?|horas?|d[ií]as?|semanas?|seconds?|minutes?|hours?|days?|weeks?)\\b/.test(
        text
      )
    ) {
      return true;
    }
    return text.length < 24 && /\\b(hace|ago)\\b/.test(text);
  };
  const normalizeIdentity = (value) =>
    (value || '')
      .replace(/\\s+/g, ' ')
      .trim()
      .toLowerCase()
      .slice(0, 160);
  const cardIdentity = (card, titleSelectors) => {
    const lines = (card.innerText || '')
      .split('\\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const meaningful = lines.filter((line) => !timeLike(line));
    let name = readText(card, titleSelectors, []);
    if (!name) {
      const emphasised = visibleMatches(card, [
        '[class*="name" i]',
        '[class*="title" i]',
        '[class*="contact" i]',
        'h1, h2, h3, h4, h5, h6',
        'strong, b'
      ]);
      if (emphasised) {
        for (const node of emphasised.nodes) {
          const value = (node.innerText || '').trim();
          if (value && !timeLike(value)) {
            name = value;
            break;
          }
        }
      }
    }
    if (!name && meaningful.length > 0) name = meaningful[0];
    if (name && name.length > 120) name = name.slice(0, 120);
    let preview = null;
    for (const line of meaningful) {
      if (line !== name) {
        preview = line.length > 160 ? line.slice(0, 160) : line;
        break;
      }
    }
    return { name: name || null, preview: preview };
  };
`;

const conversationCardsScript = `
(spec) => {
${helpersSource}
${cardIdentitySource}
  const listMatch = visibleMatches(document.body, spec.listSelectors);
  if (!listMatch) {
    return {
      selector: null,
      cards: [],
      reportedTotal: null,
      reportedTotalIsAuthoritative: false,
      renderedCardHeight: 0,
      listScrollHeight: 0
    };
  }
  const parseCount = (value) => {
    const raw = (value || '').trim();
    const normalized = /^\\d+$/.test(raw)
      ? raw
      : /^\\d{1,3}(?:[,.\\s]\\d{3})+$/.test(raw)
        ? raw.replace(/[,.\\s]/g, '')
        : '';
    if (!normalized) return null;
    const parsed = Number(normalized);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  };
  const authoritativeTotals = [];
  const candidateTotals = [];
  for (const attribute of ['aria-rowcount', 'aria-setsize']) {
    const value = parseCount(listMatch.nodes[0].getAttribute(attribute));
    if (value !== null) authoritativeTotals.push(value);
  }
  for (const attribute of [
    'data-total',
    'data-total-count',
    'data-row-count',
    'data-item-count'
  ]) {
    const value = parseCount(listMatch.nodes[0].getAttribute(attribute));
    if (value !== null) candidateTotals.push(value);
  }
  const cardMatch = visibleMatches(listMatch.nodes[0], spec.cardSelectors);
  if (!cardMatch) {
    const reportedTotalIsAuthoritative = authoritativeTotals.length > 0;
    const plausibleTotals = reportedTotalIsAuthoritative
      ? authoritativeTotals
      : candidateTotals;
    return {
      selector: plausibleTotals.length > 0 ? spec.cardSelectors[0] || null : null,
      cards: [],
      reportedTotal: plausibleTotals.length > 0 ? Math.max(...plausibleTotals) : null,
      reportedTotalIsAuthoritative: reportedTotalIsAuthoritative,
      renderedCardHeight: 0,
      listScrollHeight: listMatch.nodes[0].scrollHeight
    };
  }
  const cards = [];
  let renderedCardHeight = 0;
  const seenNames = new Map();
  const listRect = listMatch.nodes[0].getBoundingClientRect();
  for (let index = 0; index < cardMatch.nodes.length; index += 1) {
    const card = cardMatch.nodes[index];
    renderedCardHeight += card.getBoundingClientRect().height;
    const anchor = card.matches('a') ? card : card.querySelector('a');
    const attributes = {};
    for (const name of [
      'data-conversation-id',
      'data-chat-id',
      'data-thread-id',
      'data-ticket-id',
      'data-contact-id',
      'data-id',
      'data-key',
      'data-uuid',
      'data-index',
      'data-row-index',
      'aria-posinset',
      'id'
    ]) {
      const value = card.getAttribute(name);
      if (value) attributes[name] = value;
    }
    const cardRect = card.getBoundingClientRect();
    attributes['layout-position'] = String(
      Math.round(listMatch.nodes[0].scrollTop + cardRect.top - listRect.top)
    );
    const setSize = parseCount(card.getAttribute('aria-setsize'));
    if (setSize !== null) authoritativeTotals.push(setSize);
    const identity = cardIdentity(card, spec.titleSelectors);
    const key = normalizeIdentity(identity.name);
    const occurrence = seenNames.get(key) || 0;
    seenNames.set(key, occurrence + 1);
    cards.push({
      index: index,
      href: anchor ? anchor.getAttribute('href') : null,
      attributes: attributes,
      visibleMetadata: card.innerText || '',
      contactName: identity.name,
      previewText: identity.preview,
      occurrence: occurrence,
      channelHint: readText(card, spec.channelSelectors, [])
    });
  }
  const plausibleAuthoritativeTotals = authoritativeTotals.filter(
    (total) => total >= cards.length
  );
  const plausibleCandidateTotals = candidateTotals.filter((total) => total >= cards.length);
  const reportedTotalIsAuthoritative = plausibleAuthoritativeTotals.length > 0;
  const plausibleTotals = reportedTotalIsAuthoritative
    ? plausibleAuthoritativeTotals
    : plausibleCandidateTotals;
  return {
    selector: cardMatch.selector,
    cards: cards,
    reportedTotal: plausibleTotals.length > 0 ? Math.max(...plausibleTotals) : null,
    reportedTotalIsAuthoritative: reportedTotalIsAuthoritative,
    renderedCardHeight: renderedCardHeight,
    listScrollHeight: listMatch.nodes[0].scrollHeight
  };
}
`;

const findRowScript = `
(spec) => {
${helpersSource}
${cardIdentitySource}
  const listMatch = visibleMatches(document.body, spec.listSelectors);
  if (!listMatch) return null;
  const cardMatch = visibleMatches(listMatch.nodes[0], spec.cardSelectors);
  if (!cardMatch) return null;
  const wantedName = normalizeIdentity(spec.contactName);
  const wantedPreview = normalizeIdentity(spec.previewText);
  const seenNames = new Map();
  let renderedCardHeight = 0;
  for (const card of cardMatch.nodes) renderedCardHeight += card.getBoundingClientRect().height;
  const likelyVirtualized =
    cardMatch.nodes.length > 0 &&
    listMatch.nodes[0].scrollHeight > Math.max(renderedCardHeight * 1.5, 1);
  const hasGlobalPosition =
    Boolean(spec.stableAttributes && spec.stableAttributes['aria-posinset']) ||
    Boolean(spec.stableAttributes && spec.stableAttributes['data-row-index']) ||
    Boolean(spec.stableAttributes && spec.stableAttributes['data-index']) ||
    Boolean(spec.stableAttributes && spec.stableAttributes['layout-position']);
  let best = null;
  for (let index = 0; index < cardMatch.nodes.length; index += 1) {
    const card = cardMatch.nodes[index];
    const anchor = card.matches('a') ? card : card.querySelector('a');
    const href = anchor ? anchor.getAttribute('href') : null;
    const strongAttributeNames = [
      'data-conversation-id',
      'data-chat-id',
      'data-thread-id',
      'data-ticket-id',
      'data-id',
      'data-key',
      'data-uuid',
      'id'
    ];
    const positionAttributeNames = ['aria-posinset', 'data-row-index', 'data-index'];
    const strongAttributeMatches = strongAttributeNames.some(
      (attribute) =>
        spec.stableAttributes &&
        spec.stableAttributes[attribute] &&
        card.getAttribute(attribute) === spec.stableAttributes[attribute]
    );
    const positionMatches = positionAttributeNames.some(
      (attribute) =>
        spec.stableAttributes &&
        spec.stableAttributes[attribute] &&
        card.getAttribute(attribute) === spec.stableAttributes[attribute]
    );
    const wantedLayoutPosition = Number(
      spec.stableAttributes && spec.stableAttributes['layout-position']
    );
    const cardRect = card.getBoundingClientRect();
    const listRect = listMatch.nodes[0].getBoundingClientRect();
    const currentLayoutPosition = Math.round(
      listMatch.nodes[0].scrollTop + cardRect.top - listRect.top
    );
    const layoutPositionMatches =
      Number.isFinite(wantedLayoutPosition) &&
      Math.abs(currentLayoutPosition - wantedLayoutPosition) <= 2;
    const identity = cardIdentity(card, spec.titleSelectors);
    const name = normalizeIdentity(identity.name);
    const occurrence = seenNames.get(name) || 0;
    seenNames.set(name, occurrence + 1);

    let score = 0;
    let basis = '';
    if (strongAttributeMatches) {
      score = 100;
      basis = 'attribute';
    } else if (spec.href && href === spec.href) {
      score = 100;
      basis = 'href';
    } else if (wantedName && name === wantedName) {
      const previewMatches = Boolean(wantedPreview) && normalizeIdentity(identity.preview) === wantedPreview;
      const occurrenceMatches = occurrence === spec.occurrence;
      if (positionMatches || layoutPositionMatches) {
        score = 90;
        basis = 'global position';
      } else if (previewMatches && occurrenceMatches) {
        score = 80;
        basis = 'name and preview';
      } else if (previewMatches) {
        score = 70;
        basis = 'name and preview';
      } else if (occurrenceMatches) {
        score = 60;
        basis = 'name and position';
      } else {
        score = 40;
        basis = 'name only';
      }
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { selector: cardMatch.selector, index: index, score: score, basis: basis };
    }
  }
  if (!best) return null;
  const matchingNameCount = seenNames.get(wantedName) || 0;
  // A per-render occurrence is not a global position in a virtualized list.
  // Do not let it select the wrong duplicate before the real positional row
  // has been scrolled into view.
  if (
    best.score <= 60 &&
    (matchingNameCount !== 1 || (likelyVirtualized && hasGlobalPosition))
  ) {
    return null;
  }
  for (const stale of document.querySelectorAll('[${ROW_TARGET_ATTRIBUTE}]')) {
    stale.removeAttribute('${ROW_TARGET_ATTRIBUTE}');
  }
  const chosen = cardMatch.nodes[best.index];
  chosen.setAttribute('${ROW_TARGET_ATTRIBUTE}', '1');
  if (spec.activate) {
    // Open the row in the same evaluate that found it. A virtualized list
    // re-renders on scroll, so letting Playwright auto-scroll before clicking
    // would detach this element first. element.click() also drives anchor
    // navigation and framework click handlers, unlike a dispatched event.
    const clickable = chosen.matches('a, button, [role="button"], [role="link"]')
      ? chosen
      : chosen.querySelector('a, button, [role="button"], [role="link"]') || chosen;
    clickable.click();
  }
  return best;
}
`;

export const ROW_TARGET_SELECTOR = `[${ROW_TARGET_ATTRIBUTE}]`;

export async function clearConversationRowTarget(page: Page): Promise<void> {
  await page
    .evaluate(
      `(() => { for (const node of document.querySelectorAll('${ROW_TARGET_SELECTOR}')) node.removeAttribute('${ROW_TARGET_ATTRIBUTE}'); })()`,
    )
    .catch(() => undefined);
}

export interface ConversationRowMatch {
  selector: string;
  index: number;
  score: number;
  basis: string;
}

export async function findConversationRow(
  page: Page,
  selectors: SelectorConfig,
  target: Pick<
    DiscoveredConversation,
    'href' | 'stableAttributes' | 'contactName' | 'previewText' | 'occurrence'
  >,
  activate = false,
): Promise<ConversationRowMatch | null> {
  const spec = JSON.stringify({
    listSelectors: selectors.conversationList,
    cardSelectors: selectors.conversationCard,
    titleSelectors: selectors.conversationTitle,
    href: target.href,
    stableAttributes: target.stableAttributes,
    contactName: target.contactName,
    previewText: target.previewText,
    occurrence: target.occurrence,
    activate,
  });
  return page.evaluate<ConversationRowMatch | null>(`(${findRowScript})(${spec})`);
}

const conversationMetadataScript = `
(spec) => {
${helpersSource}
  const root = document.body;
  const listMatch = visibleMatches(root, spec.listSelectors);
  const list = listMatch ? listMatch.nodes[0] : null;
  const readOutsideList = (selectorList) => {
    for (const selector of selectorList || []) {
      let found = null;
      try {
        found = root.querySelectorAll(selector);
      } catch (error) {
        continue;
      }
      for (const node of found) {
        if (!isVisible(node)) continue;
        if (list && list.contains(node)) continue;
        const text = node.innerText ? node.innerText.trim() : '';
        if (text) return text;
        const attribute = attributeText(node, ['aria-label', 'title', 'data-tooltip']);
        if (attribute) return attribute;
      }
    }
    return null;
  };
  const labelMatch = visibleMatches(root, spec.labelSelectors);
  const labels = [];
  if (labelMatch) {
    for (const node of labelMatch.nodes) {
      const value = (node.innerText || '').trim();
      if (value) labels.push(value);
    }
  }
  return {
    title: readOutsideList(spec.titleSelectors),
    status: readText(root, spec.statusSelectors, []),
    assignedAgent: readText(root, spec.agentSelectors, []),
    team: readText(root, spec.teamSelectors, []),
    labels: labels
  };
}
`;

const historyCycleScript = `
async (spec) => {
${helpersSource}
  const historyMatch = visibleMatches(document.body, spec.historySelectors);
  if (!historyMatch) return null;
  const history = historyMatch.nodes[0];
  const metricsOf = (element) => ({
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight
  });
  const before = metricsOf(history);

  if (spec.scroll !== 'none') {
    if (spec.scroll === 'top') history.scrollTop = 0;
    else history.scrollTop = Math.max(0, history.scrollTop - history.clientHeight * 0.8);
    history.dispatchEvent(new Event('scroll', { bubbles: true }));
    await new Promise((done) => {
      let lastChange = Date.now();
      const started = Date.now();
      let lastHeight = history.scrollHeight;
      const observer = new MutationObserver(() => {
        lastChange = Date.now();
      });
      observer.observe(history, { childList: true, subtree: true });
      const timer = setInterval(() => {
        if (history.scrollHeight !== lastHeight) {
          lastHeight = history.scrollHeight;
          lastChange = Date.now();
        }
        const quiet = Date.now() - lastChange >= spec.quietMs;
        const expired = Date.now() - started >= spec.maximumWaitMs;
        if (quiet || expired) {
          clearInterval(timer);
          observer.disconnect();
          done();
        }
      }, 20);
    });
  }

  const known = new Set(spec.knownIds || []);
  const rowMatch = visibleMatches(history, spec.rowSelectors);
  const rows = [];
  if (rowMatch) {
    const historyRect = history.getBoundingClientRect();
    for (const row of rowMatch.nodes) {
      const positionId =
        row.getAttribute('aria-posinset') ||
        row.getAttribute('data-row-index') ||
        row.getAttribute('data-index');
      const stableId =
        row.getAttribute('data-message-id') ||
        row.getAttribute('data-event-id') ||
        row.getAttribute('data-id') ||
        row.getAttribute('data-key') ||
        row.getAttribute('data-uuid') ||
        row.id ||
        (positionId ? 'position:' + positionId : null);
      if (stableId && known.has(stableId)) {
        rows.push({ knownId: stableId });
        continue;
      }
      const textMatch = visibleMatches(row, spec.textSelectors);
      const texts = [];
      if (textMatch) for (const node of textMatch.nodes) texts.push(node.innerText || '');
      const attachments = readAttachments(row, spec.attachmentSelectors);
      const measured = textMatch ? textMatch.nodes[0] : row;
      const rect = measured.getBoundingClientRect();
      let horizontalRatio = null;
      if (historyRect.width > 0) {
        const center = rect.x + rect.width / 2;
        horizontalRatio = Math.max(0, Math.min(1, (center - historyRect.x) / historyRect.width));
      }
      const metadata = [
        row.getAttribute('class'),
        row.getAttribute('data-direction'),
        row.getAttribute('data-sender-type'),
        row.getAttribute('aria-label'),
        row.getAttribute('role')
      ]
        .filter(Boolean)
        .join(' ');
      rows.push({
        stableId: stableId,
        text: texts.join('\\n'),
        timestampRaw: readText(row, spec.timestampSelectors, spec.timestampAttributes),
        senderName: readText(row, spec.senderSelectors, ['data-sender', 'data-author', 'data-name']),
        metadata: metadata,
        horizontalRatio: horizontalRatio,
        attachmentUrls: attachments.urls,
        attachmentNames: attachments.names,
        attachmentTypes: attachments.types
      });
    }
  }

  const alerts = [];
  for (const node of document.querySelectorAll('[role="alert"]')) {
    const text = node.innerText || '';
    if (text.trim()) alerts.push(text);
  }
  return { rows: rows, before: before, after: metricsOf(history), alerts: alerts };
}
`;

export interface HistoryCycle {
  rows: HistoryRow[];
  before: { scrollTop: number; scrollHeight: number; clientHeight: number };
  after: { scrollTop: number; scrollHeight: number; clientHeight: number };
  alerts: string[];
}

export type HistoryRow = RawMessageRow | { knownId: string };

export function isKnownRow(row: HistoryRow): row is { knownId: string } {
  return typeof (row as { knownId?: string }).knownId === 'string';
}

export async function advanceHistoryCycle(
  page: Page,
  selectors: SelectorConfig,
  options: {
    scroll: 'none' | 'top' | 'up';
    quietMs: number;
    maximumWaitMs: number;
    knownIds: string[];
  },
): Promise<HistoryCycle | null> {
  const spec = JSON.stringify({
    historySelectors: selectors.messageHistory,
    rowSelectors: selectors.messageRow,
    textSelectors: selectors.messageText,
    timestampSelectors: selectors.messageTimestamp,
    timestampAttributes: TIMESTAMP_ATTRIBUTES,
    senderSelectors: selectors.messageSender,
    attachmentSelectors: selectors.attachment,
    ...options,
  });
  return page.evaluate<HistoryCycle | null>(`(${historyCycleScript})(${spec})`);
}

const TIMESTAMP_ATTRIBUTES = ['datetime', 'data-timestamp', 'title', 'aria-label'];

export async function extractConversationCards(
  page: Page,
  selectors: SelectorConfig,
): Promise<ConversationCardsResult> {
  const spec = JSON.stringify({
    listSelectors: selectors.conversationList,
    cardSelectors: selectors.conversationCard,
    titleSelectors: selectors.conversationTitle,
    channelSelectors: selectors.channelIndicator,
  });
  return page.evaluate<ConversationCardsResult>(`(${conversationCardsScript})(${spec})`);
}

export async function extractConversationMetadata(
  page: Page,
  selectors: SelectorConfig,
): Promise<ConversationMetadata> {
  const spec = JSON.stringify({
    listSelectors: selectors.conversationList,
    titleSelectors: selectors.conversationTitle,
    statusSelectors: selectors.conversationStatus,
    agentSelectors: selectors.assignedAgent,
    teamSelectors: selectors.team,
    labelSelectors: selectors.labels,
  });
  return page.evaluate<ConversationMetadata>(`(${conversationMetadataScript})(${spec})`);
}
