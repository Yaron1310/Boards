import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from './queryKeys';
import * as wm from '@/services/workManagementService';
import type { CreateItemData, UpdateItemData, ListItemsParams, ReorderItemUpdate, DuplicateItemMode } from '@/services/workManagementService';
import type { Item, PaginatedResponse } from '@/types';

function mergeItemPatch(item: Item, patch: UpdateItemData): Item {
  return {
    ...item,
    ...(patch.name !== undefined && { name: patch.name }),
    ...(patch.status !== undefined && { status: patch.status }),
    ...(patch.dueDate !== undefined && { dueDate: patch.dueDate }),
    ...(patch.assignees !== undefined && { assignees: patch.assignees }),
    ...(patch.dependencies !== undefined && { dependencies: patch.dependencies }),
    ...(patch.values !== undefined && { values: { ...item.values, ...patch.values } }),
  };
}

export const useItems = <TSelected = PaginatedResponse<Item>>(
  params: ListItemsParams = {},
  enabled = true,
  select?: (data: PaginatedResponse<Item>) => TSelected,
) => {
  const qc = useQueryClient();
  return useQuery({
    queryKey: queryKeys.items.list(params),
    queryFn: async () => {
      const result = await wm.listItems(params);
      result.data.forEach((item) => {
        qc.setQueryData(queryKeys.items.one(item.id), item);
      });
      return result;
    },
    enabled,
    staleTime: 60 * 1000,
    select,
  });
};

export const useGroupItems = (
  groupId: string,
  cursor: string | undefined,
  limit: number,
  enabled = true,
  includeArchived = false,
) => {
  const qc = useQueryClient();
  return useQuery({
    queryKey: queryKeys.items.group(groupId, cursor, limit, includeArchived),
    queryFn: async () => {
      const result = await wm.listItems({ groupId, cursor, limit, includeArchived });
      result.data.forEach((item) => {
        qc.setQueryData(queryKeys.items.one(item.id), item);
      });
      return result;
    },
    enabled: enabled && !!groupId,
    staleTime: 60 * 1000,
  });
};

export const useItem = (id: string, enabled = true) =>
  useQuery({
    queryKey: queryKeys.items.one(id),
    queryFn: () => wm.getItem(id),
    enabled: enabled && !!id,
    staleTime: 60 * 1000,
  });

// Optimistic rows carry a temp id until the server answers. Edits made to such a row in the
// meantime wait here for the create to finish, then go out under the real id.
const tempIdByVars = new WeakMap<object, string>();
const pendingCreates = new Map<string, Promise<Item>>();
const resolvedTempIds = new Map<string, string>();
// Edits to a temp row that are still in flight — the create's refetch waits for them so the
// refetched row already contains the edited values (no flicker).
const pendingEdits = new Map<string, Set<Promise<unknown>>>();

function trackTempEdit(tempId: string, run: () => Promise<unknown>): Promise<unknown> {
  const p = run();
  const set = pendingEdits.get(tempId) ?? new Set<Promise<unknown>>();
  set.add(p);
  pendingEdits.set(tempId, set);
  const done = () => { set.delete(p); };
  p.then(done, done);
  return p;
}

async function settleTempEdits(tempId: string) {
  let set = pendingEdits.get(tempId);
  while (set && set.size) {
    await Promise.allSettled([...set]);
    set = pendingEdits.get(tempId);
  }
  pendingEdits.delete(tempId);
}

async function resolveItemId(id: string): Promise<string> {
  if (!id.startsWith('temp-')) return id;
  const pending = pendingCreates.get(id);
  if (pending) return (await pending).id;
  const resolved = resolvedTempIds.get(id);
  if (resolved) return resolved;
  throw new Error('This item is still being created or failed to save.');
}

export const useCreateItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateItemData) => {
      const promise = wm.createItem(data);
      const tempId = tempIdByVars.get(data);
      if (tempId) {
        pendingCreates.set(tempId, promise);
        promise.then((item) => resolvedTempIds.set(tempId, item.id)).catch(() => undefined)
          .finally(() => pendingCreates.delete(tempId));
      }
      return promise;
    },

    // Optimistic: the row appears at once (temp id) so the UI never blocks on the round trip.
    onMutate: async (data) => {
      await qc.cancelQueries({ queryKey: ['items', 'group', data.groupId] });
      const snapshots = qc.getQueriesData<PaginatedResponse<Item>>({ queryKey: ['items', 'group', data.groupId] });
      const tempItem: Item = {
        id: `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        workspaceId: data.workspaceId,
        boardId: data.boardId,
        groupId: data.groupId,
        name: data.name,
        order: Number.MAX_SAFE_INTEGER,
        createdBy: '',
        values: (data.values ?? {}) as Item['values'],
      };
      tempIdByVars.set(data, tempItem.id);
      for (const [key, value] of snapshots) {
        if (!value || !Array.isArray(value.data)) continue;
        // Only the last page (no further pages) receives the new row.
        if (value.hasMore) continue;
        qc.setQueryData(key, { ...value, data: [...value.data, tempItem], total: (value.total ?? value.data.length) + 1 });
      }
      return { snapshots, tempId: tempItem.id };
    },

    onError: (_err, _vars, context) => {
      context?.snapshots.forEach(([key, value]) => qc.setQueryData(key, value));
    },

    onSettled: async (_data, _err, variables, context) => {
      if (context?.tempId) await settleTempEdits(context.tempId);
      void qc.invalidateQueries({ queryKey: ['items', 'group', variables.groupId] });
    },
  });
};

export const useUpdateItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateItemData }) => {
      const run = async () => wm.updateItem(await resolveItemId(id), patch);
      return id.startsWith('temp-') ? (trackTempEdit(id, run) as Promise<Item>) : run();
    },

    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: ['items'] });

      type CacheEntry = { key: readonly unknown[]; value: unknown };
      const snapshots: CacheEntry[] = [];

      for (const [key, value] of qc.getQueriesData<PaginatedResponse<Item> | Item>({ queryKey: ['items'] })) {
        if (!value) continue;
        snapshots.push({ key, value });

        if ('data' in value && Array.isArray((value as PaginatedResponse<Item>).data)) {
          const list = value as PaginatedResponse<Item>;
          qc.setQueryData(key, {
            ...list,
            data: list.data.map((item) => item.id === id ? mergeItemPatch(item, patch) : item),
          });
        } else if ((value as Item).id === id) {
          qc.setQueryData(key, mergeItemPatch(value as Item, patch));
        }
      }

      return { snapshots };
    },

    onError: (_err, _vars, context) => {
      context?.snapshots.forEach(({ key, value }) => qc.setQueryData(key, value));
    },

    onSuccess: (updated) => {
      qc.setQueryData(queryKeys.items.one(updated.id), updated);
      void qc.invalidateQueries({ queryKey: ['items'] });
    },
  });
};

export const useReorderItems = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (updates: ReorderItemUpdate[]) => wm.reorderItems(updates),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['items'] });
    },
  });
};

export const useDuplicateItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, mode, includeSubitems }: { id: string; mode: DuplicateItemMode; includeSubitems: boolean }) =>
      wm.duplicateItem(id, mode, includeSubitems),
    onSuccess: (created, { includeSubitems }) => {
      qc.setQueryData(queryKeys.items.one(created.id), created);
      void qc.invalidateQueries({ queryKey: ['items'] });
      if (includeSubitems) {
        // A copied subitem table brings its own group + columns.
        void qc.invalidateQueries({ queryKey: ['groups', created.boardId, 'subitem'] });
        void qc.invalidateQueries({ queryKey: ['columns'] });
      }
    },
  });
};

export const useArchiveItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => wm.archiveItem(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['items'] });
    },
  });
};

export const useRestoreItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => wm.restoreItem(id),
    onSuccess: (restored) => {
      qc.setQueryData(queryKeys.items.one(restored.id), restored);
      void qc.invalidateQueries({ queryKey: ['items'] });
    },
  });
};

export const useDeleteItem = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => wm.deleteItem(id),
    onSuccess: (_data, id) => {
      qc.removeQueries({ queryKey: queryKeys.items.one(id) });
      void qc.invalidateQueries({ queryKey: ['items'] });
    },
  });
};
