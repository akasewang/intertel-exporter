import { describe, expect, it } from 'vitest';
import { RunProgress } from '../src/export/run-progress.js';

describe('export progress totals', () => {
  it('shows an authoritative list total during discovery', async () => {
    const progress = new RunProgress();

    await progress.discovering(30, 150);

    expect(progress.snapshot().total).toBe(150);
    expect(progress.snapshot().note).toBe('30 of 150 conversations found');
  });

  it('replaces the discovery total with the conversations actually selected for export', async () => {
    const progress = new RunProgress();
    await progress.discovering(150, 150);

    await progress.planned(12);

    expect(progress.snapshot().total).toBe(12);
    expect(progress.snapshot().note).toBe('12 conversations queued for this run');
  });

  it('never displays a reported total smaller than the conversations already discovered', async () => {
    const progress = new RunProgress();

    await progress.discovering(42, 30);

    expect(progress.snapshot().total).toBe(42);
    expect(progress.snapshot().note).toBe('42 conversations found so far');
  });

  it('tracks staged current-run work independently of records from earlier runs', async () => {
    const progress = new RunProgress();
    await progress.planned(2);
    await progress.wroteWorkbook(100, 500);
    await progress.finishConversation('completed', 4);

    expect(progress.snapshot().note).toMatch(/^1 conversation\(s\) staged/);
  });
});
