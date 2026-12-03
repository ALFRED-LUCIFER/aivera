'use client';

import { DeleteDataPage } from '@/features/delete-data/components/DeleteDataPage.tsx';
import { useDeleteDataController } from '@/features/delete-data/hooks/useDeleteDataController.ts';

export function DeleteData({ token }: { token: string }) {
  return <DeleteDataPage model={useDeleteDataController(token)} />;
}
