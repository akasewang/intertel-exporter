import type { Page } from 'playwright';
import type { SelectorConfig } from '../types.js';

/**
 * Everything the parser needs from one message row, read in a single pass over the DOM.
 *
 * The scraper used to resolve a Playwright locator per field per row, which cost roughly fifteen
 * protocol round trips for every message and was repeated for every visible row on every scroll
 * cycle. These extractors do the same work inside the page and return the whole batch at once.
 */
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
  channelHint: string | null;
}

export interface ConversationMetadata {
  title: string | null;
  status: string | null;
  assignedAgent: string | null;
  team: string | null;
  labels: string[];
}

/**
 * Page-side helpers shared by every extractor. They reproduce Playwright's own semantics: a
 * selector list is tried in order and the first one with at least one *visible* match wins.
 */
const helpersSource = `
  const isVisible = (node) => {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (!rect.width && !rect.height) return false;
    const style = globalThis.getComputedStyle(node);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  const visibleMatches = (scope, selectorList) => {
    for (const selector of selectorList || []) {
      let found = null;
      try {
        found = scope.querySelectorAll(selector);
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
        /* keep an unusual source value rather than dropping the attachment */
      }
      let urlName = '';
      try {
        urlName = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
      } catch (error) {
        /* the calibrated element may hold a non-URL data attribute */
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

const conversationCardsScript = `
(spec) => {
${helpersSource}
  const listMatch = visibleMatches(document.body, spec.listSelectors);
  if (!listMatch) return { selector: null, cards: [] };
  const cardMatch = visibleMatches(listMatch.nodes[0], spec.cardSelectors);
  if (!cardMatch) return { selector: null, cards: [] };
  const cards = [];
  for (let index = 0; index < cardMatch.nodes.length; index += 1) {
    const card = cardMatch.nodes[index];
    const anchor = card.matches('a') ? card : card.querySelector('a');
    const attributes = {};
    for (const name of ['data-conversation-id', 'data-contact-id', 'data-id', 'id']) {
      const value = card.getAttribute(name);
      if (value) attributes[name] = value;
    }
    cards.push({
      index: index,
      href: anchor ? anchor.getAttribute('href') : null,
      attributes: attributes,
      visibleMetadata: card.innerText || '',
      contactName: readText(card, spec.titleSelectors, []),
      channelHint: readText(card, spec.channelSelectors, [])
    });
  }
  return { selector: cardMatch.selector, cards: cards };
}
`;

/**
 * Finds one already-discovered row by the identity it was discovered with. Opening a conversation
 * used to extract and hash every rendered row just to locate one of them, which on a long list
 * cost more than the click itself.
 */
const findRowScript = `
(spec) => {
${helpersSource}
  const listMatch = visibleMatches(document.body, spec.listSelectors);
  if (!listMatch) return null;
  const cardMatch = visibleMatches(listMatch.nodes[0], spec.cardSelectors);
  if (!cardMatch) return null;
  for (let index = 0; index < cardMatch.nodes.length; index += 1) {
    const card = cardMatch.nodes[index];
    const anchor = card.matches('a') ? card : card.querySelector('a');
    const href = anchor ? anchor.getAttribute('href') : null;
    const identities = [
      card.getAttribute('data-conversation-id'),
      card.getAttribute('data-id'),
      card.getAttribute('id'),
      href
    ];
    if (identities.indexOf(spec.id) !== -1 || (spec.href && href === spec.href)) {
      return { selector: cardMatch.selector, index: index };
    }
  }
  return null;
}
`;

/** Returns where the conversation's row is in the list, or null when it is not rendered. */
export async function findConversationRow(
  page: Page,
  selectors: SelectorConfig,
  target: { id: string; href: string | null },
): Promise<{ selector: string; index: number } | null> {
  const spec = JSON.stringify({
    listSelectors: selectors.conversationList,
    cardSelectors: selectors.conversationCard,
    id: target.id,
    href: target.href,
  });
  return page.evaluate<{ selector: string; index: number } | null>(`(${findRowScript})(${spec})`);
}

const conversationMetadataScript = `
(spec) => {
${helpersSource}
  const root = document.body;
  const labelMatch = visibleMatches(root, spec.labelSelectors);
  const labels = [];
  if (labelMatch) {
    for (const node of labelMatch.nodes) {
      const value = (node.innerText || '').trim();
      if (value) labels.push(value);
    }
  }
  return {
    title: readText(root, spec.titleSelectors, []),
    status: readText(root, spec.statusSelectors, []),
    assignedAgent: readText(root, spec.agentSelectors, []),
    team: readText(root, spec.teamSelectors, []),
    labels: labels
  };
}
`;

/**
 * One whole scroll cycle, performed inside the page: scroll, wait for the panel to stop changing,
 * then read it. Doing it in a single call removes six browser round trips per cycle and lets the
 * quiet window start the instant the scroll happens instead of after a hop back to Node.
 *
 * Rows already captured come back as a bare id, so a long conversation stops re-serialising its
 * whole history on every cycle — only the newly loaded messages carry their text across.
 */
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
      observer.observe(history, { childList: true, subtree: true, characterData: true });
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
      const stableId =
        row.getAttribute('data-message-id') || row.getAttribute('data-id') || row.id || null;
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
        senderName: readText(row, spec.senderSelectors, []),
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

/** Narrows a cycle row to the compact form used for messages the scraper already holds. */
export function isKnownRow(row: HistoryRow): row is { knownId: string } {
  return typeof (row as { knownId?: string }).knownId === 'string';
}

/** Narrows a cycle row to a freshly read message. */
export function isFreshRow(row: HistoryRow): row is RawMessageRow {
  return !isKnownRow(row);
}

/** Runs one scroll-and-read cycle over the message history in a single round trip. */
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

/** Reads every visible conversation row inside the list panel in one round trip. */
export async function extractConversationCards(
  page: Page,
  selectors: SelectorConfig,
): Promise<{ selector: string | null; cards: RawConversationCard[] }> {
  const spec = JSON.stringify({
    listSelectors: selectors.conversationList,
    cardSelectors: selectors.conversationCard,
    titleSelectors: selectors.conversationTitle,
    channelSelectors: selectors.channelIndicator,
  });
  return page.evaluate<{ selector: string | null; cards: RawConversationCard[] }>(
    `(${conversationCardsScript})(${spec})`,
  );
}

/** Reads the open conversation's header and detail fields in one round trip. */
export async function extractConversationMetadata(
  page: Page,
  selectors: SelectorConfig,
): Promise<ConversationMetadata> {
  const spec = JSON.stringify({
    titleSelectors: selectors.conversationTitle,
    statusSelectors: selectors.conversationStatus,
    agentSelectors: selectors.assignedAgent,
    teamSelectors: selectors.team,
    labelSelectors: selectors.labels,
  });
  return page.evaluate<ConversationMetadata>(`(${conversationMetadataScript})(${spec})`);
}
