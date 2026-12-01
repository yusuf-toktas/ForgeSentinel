import { formatDuration, parseDuration, type CaseDTO } from '@forge/shared';
import { Gavel } from 'lucide-react';
import { useState } from 'react';
import { useGuildAction } from '../lib/hooks';
import { useI18n } from '../lib/i18n';
import { Dialog } from './dialog';
import { Field, Select, TextArea, TextInput } from './form';
import { Button } from './ui';

export type ModActionType = 'warn' | 'timeout' | 'untimeout' | 'kick' | 'ban' | 'unban' | 'note';

/** Duration typed as "10m", "2h30m", "7d" (a bare number means minutes). */
export function DurationField({ label, value, onChange, help, required }: { label: string; value: string; onChange(v: string): void; help?: string; required?: boolean }) {
  const { t } = useI18n();
  const seconds = value.trim() ? parseDuration(value) : null;
  const error = value.trim() && !seconds ? t('Use a duration like 30m, 2h or 7d.') : undefined;
  return (
    <Field label={label} help={seconds ? `= ${formatDuration(seconds)}` : help} error={error}>
      <TextInput value={value} onChange={(e) => onChange(e.target.value)} placeholder="10m, 2h, 7d" required={required} />
    </Field>
  );
}

/**
 * One dialog for every member action. The server re-checks Discord's role hierarchy and the
 * actor's own permissions, so the form only guides; it never decides.
 */
export function ModActionDialog({ open, onOpenChange, userId: initialUser, initial = 'warn', allowed }: { open: boolean; onOpenChange(v: boolean): void; userId?: string; initial?: ModActionType; allowed?: ModActionType[] }) {
  const { t } = useI18n();
  const [type, setType] = useState<ModActionType>(initial);
  const [userId, setUserId] = useState(initialUser ?? '');
  const [reason, setReason] = useState('');
  const [duration, setDuration] = useState(initial === 'timeout' ? '1h' : '');
  const [deleteDays, setDeleteDays] = useState('0');
  const action = useGuildAction<Record<string, unknown>, { case: CaseDTO; escalation?: CaseDTO | null; activeWarnings?: number }>('POST', '/actions', {
    invalidate: ['cases', 'members', 'member', 'bans'],
    success: (r) => t('Case #{n} recorded', { n: r.case.caseNumber }),
    onSuccess: () => {
      onOpenChange(false);
      setReason('');
    },
  });
  const labels: Record<ModActionType, string> = { warn: t('Warn'), timeout: t('Time out'), untimeout: t('Remove timeout'), kick: t('Kick'), ban: t('Ban'), unban: t('Unban'), note: t('Add a private note') };
  const types = (allowed ?? (Object.keys(labels) as ModActionType[])).map((v) => ({ value: v, label: labels[v] }));
  const seconds = duration.trim() ? parseDuration(duration) : null;
  const needsDuration = type === 'timeout';
  const invalid = !/^\d{15,21}$/.test(userId) || (needsDuration && !seconds) || (type === 'note' && !reason.trim()) || (Boolean(duration.trim()) && !seconds);
  const submit = () => {
    const base = { type, userId };
    if (type === 'note') return action.mutate({ ...base, text: reason.trim() });
    const body: Record<string, unknown> = { ...base, reason: reason.trim() || null };
    if (type === 'timeout') body.durationSeconds = seconds;
    if (type === 'ban') {
      if (seconds) body.durationSeconds = seconds;
      body.deleteMessageSeconds = Number(deleteDays) * 86_400;
    }
    action.mutate(body);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('Moderation action')}
      description={t('The member gets a direct message if that is enabled in moderation settings. Every action is recorded as a case.')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('Cancel')}
          </Button>
          <Button variant={type === 'ban' || type === 'kick' ? 'danger' : 'primary'} icon={Gavel} disabled={invalid} loading={action.isPending} onClick={submit}>
            {labels[type]}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('Action')}>
          <Select value={type} onChange={(e) => setType(e.target.value as ModActionType)} options={types} />
        </Field>
        <Field label={t('Member ID')} help={t('Right-click a member in Discord and choose Copy User ID (developer mode).')}>
          <TextInput value={userId} onChange={(e) => setUserId(e.target.value.trim())} inputMode="numeric" disabled={Boolean(initialUser)} />
        </Field>
        {(type === 'timeout' || type === 'ban') && (
          <DurationField
            label={type === 'ban' ? t('Ban length (leave empty for permanent)') : t('Timeout length')}
            value={duration}
            onChange={setDuration}
            help={type === 'timeout' ? t('Up to 28 days.') : undefined}
            required={type === 'timeout'}
          />
        )}
        {type === 'ban' && (
          <Field label={t('Delete their recent messages')}>
            <Select value={deleteDays} onChange={(e) => setDeleteDays(e.target.value)} options={['0', '1', '3', '7'].map((d) => ({ value: d, label: d === '0' ? t('Keep messages') : t('Last {n} day(s)', { n: d }) }))} />
          </Field>
        )}
        <Field label={type === 'note' ? t('Note') : t('Reason')} help={type === 'note' ? t('Visible to staff only.') : t('Shown in the case and, if enabled, in the message to the member.')}>
          <TextArea rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}
