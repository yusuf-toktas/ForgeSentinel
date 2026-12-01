import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, sleep, type Harness } from './harness';

describe('log channels: members, messages, server and role changes', () => {
  let h: Harness;
  let logs: string;
  let quiet: string;
  beforeAll(async () => {
    h = await startHarness();
    logs = h.fake.addChannel(h.guild.id, 'staff-logs').id;
    quiet = h.fake.addChannel(h.guild.id, 'off-the-record').id;
    await sleep(100);
    await h.app.core.configs.patch(
      h.guild.id,
      'logging',
      { memberLogChannelId: logs, serverLogChannelId: logs, roleLogChannelId: logs, messageLogEnabled: true, messageLogChannelId: logs, ignoredChannelIds: [quiet] },
      null,
    );
  });
  afterAll(async () => h?.stop());

  const titles = () => h.fake.channelMessages(logs).map((m) => (m.embeds as { title?: string }[])[0]?.title);
  const entry = (title: string) => h.fake.channelMessages(logs).find((m) => (m.embeds as { title?: string }[])[0]?.title === title);

  it('logs joins and leaves', async () => {
    const newcomer = h.fake.createUser('newcomer');
    h.fake.join(h.guild.id, newcomer);
    await h.fake.waitFor(() => entry('Member joined'));
    h.fake.leave(h.guild.id, newcomer.id);
    const left = await h.fake.waitFor(() => entry('Member left'));
    expect(JSON.stringify(left.embeds)).toContain(newcomer.id);
  });

  it('logs edited and deleted messages with their text, except in ignored channels', async () => {
    const msg = h.fake.postMessage(h.general, h.member.id, 'first version');
    await sleep(100);
    h.fake.editMessage(h.general, msg.id, 'second version');
    const edited = await h.fake.waitFor(() => entry('Message edited'));
    expect(JSON.stringify(edited.embeds)).toContain('first version');
    expect(JSON.stringify(edited.embeds)).toContain('second version');
    h.fake.deleteMessage(h.general, msg.id);
    const deleted = await h.fake.waitFor(() => entry('Message deleted'));
    expect(JSON.stringify(deleted.embeds)).toContain('second version');

    const hidden = h.fake.postMessage(quiet, h.member.id, 'not for the logs');
    await sleep(100);
    h.fake.deleteMessage(quiet, hidden.id);
    await sleep(300);
    expect(JSON.stringify(h.fake.channelMessages(logs).map((m) => m.embeds))).not.toContain('not for the logs');
  });

  it('logs server changes with the account that made them', async () => {
    const doomed = h.fake.addChannel(h.guild.id, 'old-announcements').id;
    await sleep(100);
    h.fake.actAs(h.owner.id).deleteChannel(h.guild.id, doomed);
    const deleted = await h.fake.waitFor(() => entry('Channel deleted'));
    const text = JSON.stringify(deleted.embeds);
    expect(text).toContain('old-announcements');
    expect(text).toContain(`<@${h.owner.id}>`);
    expect(titles()).not.toContain(undefined);
  });
});
