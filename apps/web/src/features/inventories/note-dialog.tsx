import { type InventoryRowDto, type InventoryRowsDto, MAX_INVENTORY_NOTE_LENGTH } from '@inventory/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { problemMessage } from '@/lib/problem';
import { inventoryItemsQueryKey, setInventoryItemNote } from './api';
import { withAnswer } from './use-tick-item';

type Props = {
  inventoryId: string;
  locationId: string;
  /** The row as the list has it now, so a note somebody else wrote meanwhile is what is edited. */
  row: InventoryRowDto;
  onClose: () => void;
};

/**
 * The note of one item of a run: what the person found out about it during this inventory ("3 on
 * the list, 2 here"). It belongs to the run, not to the item, and goes to the accountant in the CSV.
 * An empty text takes the note away.
 */
export function NoteDialog({ inventoryId, locationId, row, onClose }: Props) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const fieldId = useId();
  const [text, setText] = useState(row.note ?? '');
  const note = text.trim() === '' ? null : text.trim();
  const unchanged = note === row.note;

  const save = useMutation({
    mutationFn: (value: string | null) => setInventoryItemNote(inventoryId, row.id, value),
    meta: { silentError: true },
    onSuccess: (answer) => {
      queryClient.setQueryData<InventoryRowsDto>(inventoryItemsQueryKey(inventoryId, locationId), (rows) => rows && withAnswer(rows, answer));
      toast.success(t('common.saved'));
      onClose();
    },
    // The export and the overview read the same rows: show what the server has.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['inventories'] }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!unchanged) save.mutate(note);
  };
  const failure = save.isError ? problemMessage(save.error) : null;

  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent>
        <DialogTitle>{t('inventory.note.title')}</DialogTitle>
        <DialogDescription>
          <span className="block font-medium text-foreground">{row.name}</span>
          {t('inventory.note.hint')}
        </DialogDescription>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={fieldId} className="text-sm font-medium">
              {t('inventory.note.label')}
            </label>
            <Textarea
              id={fieldId}
              value={text}
              autoFocus
              rows={4}
              maxLength={MAX_INVENTORY_NOTE_LENGTH}
              placeholder={t('inventory.note.placeholder')}
              onChange={(event) => setText(event.target.value)}
            />
            <p className="text-right text-xs text-muted-foreground" aria-hidden>
              {t('inventory.note.counter', { count: text.length, max: MAX_INVENTORY_NOTE_LENGTH })}
            </p>
          </div>
          {failure && (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          )}
          <DialogFooter>
            {row.note !== null && (
              <Button
                type="button"
                variant="outline"
                className="text-destructive sm:mr-auto"
                disabled={save.isPending}
                onClick={() => save.mutate(null)}
              >
                {t('inventory.note.remove')}
              </Button>
            )}
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={save.isPending || unchanged}>
              {t('inventory.note.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
