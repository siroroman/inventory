import type { ItemDetailDto } from '@inventory/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Plus, Trash2 } from 'lucide-react';
import { type ReactNode, useRef } from 'react';
import { Controller, useFieldArray, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { UnsavedChangesGuard } from '@/components/unsaved-changes-guard';
import { SearchPicker } from '@/components/search-picker';
import { Section, sectionTitleClass } from '@/components/section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/lib/api';
import { problemMessage } from '@/lib/problem';
import { createManufacturer, manufacturerPickerOptions } from '@/features/manufacturers/api';
import { createItem, locationPickerOptions, updateItem } from './api';
import {
  changedFields,
  emptyItemForm,
  formValuesToBody,
  type ItemFormValues,
  itemFormSchema,
  itemToFormValues,
} from './item-form-values';

type Props = {
  /** The item being edited; missing = a new item. */
  item?: ItemDetailDto;
  /** A new item starts in this location (from "Add item" on a location's page). */
  initialLocation?: { id: string; label: string };
  /**
   * A new item is created for this inventory run (from its checklist): the API adds it to the run,
   * and saving or cancelling returns to the checklist of `initialLocation`, or to the run.
   */
  inventoryId?: string;
  /** Called by "load current data" after a conflict; should refetch the item. */
  onReload?: () => void;
};

function Field({ id, label, error, children }: { id: string; label: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** Add or edit an item. Photos are not part of it yet. */
export function ItemForm({ item, initialLocation, inventoryId, onReload }: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const defaults = item ? itemToFormValues(item) : { ...emptyItemForm, location: initialLocation ?? null };
  const saved = useRef(false);

  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isDirty },
  } = useForm<ItemFormValues>({ resolver: zodResolver(itemFormSchema), defaultValues: defaults });
  const externalIds = useFieldArray({ control, name: 'externalIds' });

  // Where a new item created for an inventory run goes back to: the checklist of a location, or the run.
  const runScreen = (locationId: string | undefined) =>
    inventoryId
      ? locationId
        ? ({ to: '/inventories/$id/locations/$locationId', params: { id: inventoryId, locationId } } as const)
        : ({ to: '/inventories/$id', params: { id: inventoryId } } as const)
      : null;
  const backToRun = runScreen(initialLocation?.id);

  // Leaving with unsaved changes asks first; a saved form is not "unsaved" any more.
  const unsaved = () => isDirty && !saved.current;

  const save = useMutation({
    mutationFn: async (values: ItemFormValues) => {
      // Empty = the database assigns the next INV-nnnnn.
      if (!item) {
        return createItem({
          ...formValuesToBody(values),
          ...(values.code.trim() && { code: values.code.trim() }),
          ...(inventoryId && { inventoryId }),
        });
      }
      const changes = changedFields(defaults, values);
      // A change that trimming undoes (a trailing space) leaves nothing to send.
      if (Object.keys(changes).length === 0) return item;
      return updateItem(item.id, { ...changes, version: item.version });
    },
    // The form shows the failure itself, above the buttons.
    meta: { silentError: true },
    onSuccess: async (saved_) => {
      saved.current = true;
      await queryClient.invalidateQueries({ queryKey: ['items'] });
      // Item counts of the locations changed too.
      await queryClient.invalidateQueries({ queryKey: ['locations'] });
      if (backToRun && !item) {
        // The run's rows and numbers changed if the item joined it. The checklist is not mounted
        // while the form is open, so refetch the inactive queries too: the checklist of a location
        // with no rows before would otherwise open on the cached run and show "not in the run".
        await queryClient.invalidateQueries({ queryKey: ['inventories'], refetchType: 'all' });
        const added = 'addedToInventory' in saved_ && saved_.addedToInventory;
        if (added) toast.success(t('itemForm.addedToInventory'));
        else toast.warning(t('itemForm.notAddedToInventory'));
        // The form's location may differ from the checklist it was opened from: go where the item landed.
        const landed = added && saved_.location ? runScreen(saved_.location.id) : backToRun;
        // The form is replaced in the history, so Back does not return to it.
        await navigate({ ...(landed ?? backToRun), replace: true });
        return;
      }
      toast.success(t('common.saved'));
      await navigate({ to: '/items/$id', params: { id: saved_.id } });
    },
  });

  const fieldError = (message: string | undefined) => (message ? t(message as never) : undefined);
  const props = (name: 'name' | 'model' | 'serialNumber' | 'manufactureYear' | 'documentsUrl' | 'invoiceSupplier' | 'invoiceNumber' | 'registeredOn' | 'purchasePrice' | 'warrantyUntil' | 'lastServiceOn' | 'nextServiceOn' | 'note') => ({
    id: `item-${name}`,
    'aria-invalid': errors[name] ? (true as const) : undefined,
    'aria-describedby': errors[name] ? `item-${name}-error` : undefined,
    ...register(name),
  });

  const conflict = save.error instanceof ApiError && save.error.code === 'conflict';
  // A taken chosen ID belongs under its field; a clash of the automatic one (someone chose INV-nnnnn
  // by hand and the counter reached it) has no field to blame, so it is explained above the buttons.
  const codeRefused = save.error instanceof ApiError && save.error.code === 'duplicate_item_code';
  const autoCodeClash = codeRefused && save.variables?.code.trim() === '';
  const codeTaken = codeRefused && !autoCodeClash;
  const cancelTo = item
    ? ({ to: '/items/$id', params: { id: item.id } } as const)
    : backToRun
      ? backToRun
      : initialLocation
      ? ({ to: '/locations/$id', params: { id: initialLocation.id } } as const)
      : ({ to: '/', search: { tab: 'items' } } as const);

  return (
    <form
      noValidate
      onSubmit={handleSubmit((values) => save.mutate(values))}
      className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4"
    >
      <UnsavedChangesGuard changed={unsaved} />
      <h1 className="pt-2 text-2xl font-semibold">{item ? t('itemForm.editTitle') : t('itemForm.newTitle')}</h1>

      <Section title={t('item.sections.basic')}>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="item-code">{t('item.fields.code')}</Label>
          {item ? (
            // Fixed once created; shown so it can be read and copied.
            <Input id="item-code" value={item.code} readOnly disabled />
          ) : (
            <Input
              id="item-code"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={30}
              aria-invalid={errors.code || codeTaken ? true : undefined}
              aria-describedby="item-code-hint item-code-error"
              {...register('code')}
            />
          )}
          {!item && (
            <p id="item-code-hint" className="text-xs text-muted-foreground">
              {t('itemForm.codeHint')}
            </p>
          )}
          {(errors.code || codeTaken) && (
            <p id="item-code-error" className="text-sm text-destructive">
              {codeTaken ? t('itemForm.codeTaken') : fieldError(errors.code?.message)}
            </p>
          )}
        </div>

        <Field id="item-name" label={t('item.fields.name')} error={fieldError(errors.name?.message)}>
          <Input {...props('name')} autoComplete="off" maxLength={200} />
        </Field>

        <Field id="item-location" label={t('item.fields.location')}>
          <Controller
            control={control}
            name="location"
            render={({ field }) => (
              <SearchPicker
                id="item-location"
                label={t('item.fields.location')}
                value={field.value}
                onChange={field.onChange}
                search={locationPickerOptions}
                placeholder={t('itemForm.locationPlaceholder')}
                emptyText={t('itemForm.noLocations')}
                clearable
              />
            )}
          />
        </Field>

        <Field id="item-manufacturer" label={t('item.fields.manufacturer')}>
          <Controller
            control={control}
            name="manufacturer"
            render={({ field }) => (
              <SearchPicker
                id="item-manufacturer"
                label={t('item.fields.manufacturer')}
                value={field.value}
                onChange={field.onChange}
                clearable
                search={manufacturerPickerOptions}
                placeholder={t('itemForm.manufacturerPlaceholder')}
                emptyText={t('itemForm.noManufacturers')}
                create={{
                  label: (name) => t('itemForm.createManufacturer', { name }),
                  run: async (name) => {
                    const created = await createManufacturer(name);
                    void queryClient.invalidateQueries({ queryKey: ['manufacturers'] });
                    return created;
                  },
                }}
              />
            )}
          />
        </Field>

        <Field id="item-model" label={t('item.fields.model')} error={fieldError(errors.model?.message)}>
          <Input {...props('model')} autoComplete="off" maxLength={120} />
        </Field>
        <Field id="item-serialNumber" label={t('item.fields.serialNumber')} error={fieldError(errors.serialNumber?.message)}>
          <Input {...props('serialNumber')} autoComplete="off" maxLength={120} />
        </Field>
        <Field id="item-manufactureYear" label={t('item.fields.manufactureYear')} error={fieldError(errors.manufactureYear?.message)}>
          <Input {...props('manufactureYear')} inputMode="numeric" autoComplete="off" maxLength={4} />
        </Field>

        <Field id="item-documentsUrl" label={t('itemForm.documentsUrl')} error={fieldError(errors.documentsUrl?.message)}>
          <Input {...props('documentsUrl')} type="url" inputMode="url" autoComplete="off" placeholder="https://drive.google.com/…" />
        </Field>

        <div className="mt-4 flex flex-col gap-2">
          <Label id="item-externalIds-label">{t('item.fields.externalIds')}</Label>
          <ul aria-labelledby="item-externalIds-label" className="flex flex-col gap-3">
            {externalIds.fields.map((row, index) => {
              const rowErrors = errors.externalIds?.[index];
              return (
                <li key={row.id} className="flex items-start gap-2">
                  <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                      <Input
                        aria-label={t('itemForm.externalSource', { n: index + 1 })}
                        placeholder={t('itemForm.externalSourcePlaceholder')}
                        maxLength={60}
                        autoComplete="off"
                        aria-invalid={rowErrors?.source ? true : undefined}
                        {...register(`externalIds.${index}.source`)}
                      />
                      {rowErrors?.source && <p className="text-sm text-destructive">{fieldError(rowErrors.source.message)}</p>}
                    </div>
                    <div className="flex flex-col gap-1">
                      <Input
                        aria-label={t('itemForm.externalValue', { n: index + 1 })}
                        placeholder={t('itemForm.externalValuePlaceholder')}
                        maxLength={120}
                        autoComplete="off"
                        aria-invalid={rowErrors?.value ? true : undefined}
                        {...register(`externalIds.${index}.value`)}
                      />
                      {rowErrors?.value && <p className="text-sm text-destructive">{fieldError(rowErrors.value.message)}</p>}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label={t('itemForm.removeExternalId', { n: index + 1 })}
                    // The last row stays as an empty one to type in.
                    onClick={() => (externalIds.fields.length === 1 ? externalIds.replace([{ source: '', value: '' }]) : externalIds.remove(index))}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
          {externalIds.fields.length < 20 && (
            <Button
              type="button"
              variant="outline"
              className="self-start"
              onClick={() => externalIds.append({ source: '', value: '' })}
            >
              <Plus aria-hidden />
              {t('itemForm.addExternalId')}
            </Button>
          )}
        </div>
      </Section>

      <Section title={t('itemForm.sections.registration')}>
        <fieldset className="min-w-0">
          <legend className={`${sectionTitleClass} mb-3 p-0`}>{t('item.sections.invoice')}</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="item-invoiceSupplier" label={t('item.fields.invoiceSupplier')} error={fieldError(errors.invoiceSupplier?.message)}>
              <Input {...props('invoiceSupplier')} maxLength={200} autoComplete="off" />
            </Field>
            <Field id="item-invoiceNumber" label={t('item.fields.invoiceNumber')} error={fieldError(errors.invoiceNumber?.message)}>
              <Input {...props('invoiceNumber')} maxLength={60} autoComplete="off" />
            </Field>
          </div>
        </fieldset>
        <hr className="border-border" />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="item-registeredOn" label={t('item.fields.registeredOn')} error={fieldError(errors.registeredOn?.message)}>
            <Input {...props('registeredOn')} type="date" />
          </Field>
          <Field id="item-purchasePrice" label={t('itemForm.purchasePrice')} error={fieldError(errors.purchasePrice?.message)}>
            <Input {...props('purchasePrice')} inputMode="decimal" autoComplete="off" maxLength={20} />
          </Field>
          <Field id="item-warrantyUntil" label={t('item.fields.warrantyUntil')} error={fieldError(errors.warrantyUntil?.message)}>
            <Input {...props('warrantyUntil')} type="date" />
          </Field>
          {/* Keeps the two service dates side by side. */}
          <div aria-hidden className="hidden sm:block" />
          <Field id="item-lastServiceOn" label={t('item.fields.lastServiceOn')} error={fieldError(errors.lastServiceOn?.message)}>
            <Input {...props('lastServiceOn')} type="date" />
          </Field>
          <Field id="item-nextServiceOn" label={t('item.fields.nextServiceOn')} error={fieldError(errors.nextServiceOn?.message)}>
            <Input {...props('nextServiceOn')} type="date" />
          </Field>
        </div>
      </Section>

      <Section>
        <Field id="item-note" label={t('item.sections.note')} error={fieldError(errors.note?.message)}>
          <Textarea {...props('note')} maxLength={2000} />
        </Field>
      </Section>

      {save.isError && !codeTaken && (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-md bg-danger-soft px-3 py-2.5 text-sm text-destructive">
          <p>{autoCodeClash ? t('itemForm.codeAutoClash') : problemMessage(save.error)}</p>
          {conflict && onReload && (
            <Button type="button" variant="outline" size="sm" onClick={onReload}>
              {t('itemForm.reload')}
            </Button>
          )}
        </div>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button asChild variant="outline">
          <Link {...cancelTo}>{t('itemForm.cancel')}</Link>
        </Button>
        <Button type="submit" disabled={save.isPending || save.isSuccess || (item !== undefined && !isDirty)}>
          {save.isPending ? t('itemForm.saving') : t('itemForm.save')}
        </Button>
      </div>
    </form>
  );
}
