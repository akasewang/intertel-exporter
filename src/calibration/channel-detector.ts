import type { Page } from 'playwright';

export type ChannelClassification =
  | 'facebook'
  | 'messenger'
  | 'whatsapp'
  | 'instagram'
  | 'telegram'
  | 'sms'
  | 'email'
  | 'webchat'
  | 'unknown';

const knownChannels: Array<[string, ChannelClassification]> = [
  ['facebook messenger', 'messenger'],
  ['messenger', 'messenger'],
  ['facebook', 'facebook'],
  ['whatsapp', 'whatsapp'],
  ['wa\\.me', 'whatsapp'],
  ['instagram', 'instagram'],
  ['telegram', 'telegram'],
  ['sms', 'sms'],
  ['email', 'email'],
  ['correo', 'email'],
  ['webchat', 'webchat'],
  ['web chat', 'webchat'],
  ['livechat', 'webchat'],
  ['live chat', 'webchat'],
  ['chat web', 'webchat'],
];

const channelPatterns: Array<[RegExp, ChannelClassification]> = knownChannels.map(
  ([marker, channel]) => [new RegExp(`(^|[^a-z0-9])${marker}([^a-z0-9]|$)`), channel],
);

export function classifyChannel(
  ...values: Array<string | null | undefined>
): ChannelClassification {
  const normalized = values.filter(Boolean).join(' ').toLocaleLowerCase();
  for (const [pattern, channel] of channelPatterns) {
    if (pattern.test(normalized)) return channel;
  }
  return 'unknown';
}

const channelEvidenceScript = `
(spec) => {
  const isVisible = (node) => {
    if (!node || node.nodeType !== 1) return false;
    const rect = node.getBoundingClientRect();
    if (!rect.width && !rect.height) return false;
    const style = globalThis.getComputedStyle(node);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  const excluded = (node) => {
    for (const container of spec.excludeWithin) {
      try {
        if (node.closest(container)) return true;
      } catch (error) {
        continue;
      }
    }
    return false;
  };
  for (const selector of spec.selectors) {
    let nodes = null;
    try {
      nodes = document.querySelectorAll(selector);
    } catch (error) {
      continue;
    }
    const evidence = [];
    for (const node of nodes) {
      if (!isVisible(node) || excluded(node)) continue;
      const value = [
        node.innerText,
        node.getAttribute('aria-label'),
        node.getAttribute('title'),
        node.getAttribute('data-channel'),
        node.getAttribute('data-platform'),
        node.getAttribute('href'),
        node.getAttribute('class')
      ]
        .filter(Boolean)
        .join(' ')
        .slice(0, 500);
      if (value) evidence.push(value);
    }
    if (evidence.length) return evidence;
  }
  return [];
}
`;

export async function readVisibleChannelEvidence(
  page: Page,
  selectors: string[],
  excludeWithin: string[] = [],
): Promise<string[]> {
  const spec = JSON.stringify({ selectors, excludeWithin });
  return page.evaluate<string[]>(`(${channelEvidenceScript})(${spec})`);
}
