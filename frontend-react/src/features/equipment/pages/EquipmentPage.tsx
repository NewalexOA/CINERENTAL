import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { equipmentService } from '../../../services/equipment';
import { categoriesService } from '../../../services/categories';
import { queryKeys } from '@/lib/queryKeys';
import { Equipment, EquipmentCreate, EquipmentUpdate, EquipmentStatus } from '../../../types/equipment';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '../../../components/ui/table';
import { Button } from '../../../components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../../../components/ui/select';
import { Input } from '../../../components/ui/input';
import {
  Dialog,
  DialogContent,
} from '../../../components/ui/dialog';
import { EquipmentFormDialog } from '../components/EquipmentFormDialog';
import { EquipmentDeleteDialog } from '../components/EquipmentDeleteDialog';
import { RentalStatusBadge } from '../components/RentalStatusBadge';
import { equipmentStatusPresentation } from '../utils/statusPresentation';
import { Plus, Search, QrCode, Pencil, Trash2, ScanLine } from 'lucide-react';
import { useScanSession } from '../../scanner/hooks/useScanSession';
import type { SessionItem } from '../../scanner/types/scanner.types';
import { useState, useMemo, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { flattenCategories } from '../../../utils/category-utils';
import { PaginationControls } from '../../../components/ui/pagination-controls';
import { useUrlState } from '../../../hooks/useUrlState';
import { useDebounce } from '../../../hooks/useDebounce';

const MAX_SEARCH_LENGTH = 255;

const equipmentUrlSchema = {
  page:       { type: 'number', default: 1, persist: false },
  size:       { type: 'number', default: 20 },
  search:     { type: 'string', default: '' },
  status:     { type: 'string', default: '' },
  categoryId: { type: 'number', default: null },
} as const;

export default function EquipmentPage() {
  const queryClient = useQueryClient();
  const { values: urlState, setParams } = useUrlState(equipmentUrlSchema, {
    storageKey: 'equipment-filters',
  });
  const { page, size } = urlState;
  const status = Object.prototype.hasOwnProperty.call(
    equipmentStatusPresentation,
    urlState.status,
  )
    ? (urlState.status as EquipmentStatus)
    : '';
  const categoryId =
    urlState.categoryId !== null && urlState.categoryId > 0 ? urlState.categoryId : null;
  const search = urlState.search.slice(0, MAX_SEARCH_LENGTH);

  const [searchInput, setSearchInput] = useState(search);
  const debouncedSearch = useDebounce(searchInput, 300);
  const lastCommittedSearch = useRef(search);

  useEffect(() => {
    if (debouncedSearch !== lastCommittedSearch.current) {
      lastCommittedSearch.current = debouncedSearch;
      setParams({ search: debouncedSearch, page: 1 });
    }
  }, [debouncedSearch, setParams]);

  useEffect(() => {
    if (search !== lastCommittedSearch.current) {
      lastCommittedSearch.current = search;
      setSearchInput(search);
    }
  }, [search]);

  useEffect(() => {
    if (urlState.search.length > MAX_SEARCH_LENGTH) {
      setParams({ search, page: 1 });
    }
  }, [urlState.search, search, setParams]);

  // Dialog states
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editingEquipment, setEditingEquipment] = useState<Equipment | null>(null);
  const [deletingEquipment, setDeletingEquipment] = useState<Equipment | null>(null);
  const [scanSessionEquipment, setScanSessionEquipment] = useState<Equipment | null>(null);

  const { data: categories } = useQuery({
    queryKey: queryKeys.categories.all(),
    queryFn: categoriesService.getAll
  });

  const flattenedCategories = useMemo(() => categories ? flattenCategories(categories) : [], [categories]);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: queryKeys.equipment.list({ page, size, search, status, categoryId }),
    queryFn: () => equipmentService.getPaginated({
      page,
      size,
      query: search || undefined,
      status: status || undefined,
      category_id: categoryId ?? undefined
    })
  });

  // Mutations
  const createMutation = useMutation({
    mutationFn: (data: EquipmentCreate) => equipmentService.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.equipment.all() });
      setIsCreateOpen(false);
      toast.success('Оборудование добавлено');
    },
    onError: (err) => {
      toast.error('Ошибка при добавлении оборудования');
      console.error(err);
    }
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: EquipmentUpdate }) => equipmentService.update(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.equipment.all() });
      setEditingEquipment(null);
      toast.success('Оборудование обновлено');
    },
    onError: (err) => {
      toast.error('Ошибка при обновлении оборудования');
      console.error(err);
    }
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => equipmentService.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.equipment.all() });
      setDeletingEquipment(null);
      toast.success('Оборудование удалено');
    },
    onError: (err) => {
      toast.error('Ошибка при удалении (возможно есть активные бронирования)');
      console.error(err);
    }
  });

  // Scan session
  const { activeSession, addEquipment: addToSession } = useScanSession();

  const handleAddToScanSession = (item: Equipment) => {
    if (!activeSession) {
      toast.error('Нет активной сессии сканирования. Откройте страницу сканера и создайте сессию.');
      return;
    }
    setScanSessionEquipment(item);
  };

  const confirmAddToScanSession = () => {
    if (!scanSessionEquipment || !activeSession) return;

    const sessionItem: SessionItem = {
      equipment_id: scanSessionEquipment.id,
      name: scanSessionEquipment.name,
      barcode: scanSessionEquipment.barcode,
      serial_number: scanSessionEquipment.serial_number || null,
      category_id: scanSessionEquipment.category_id,
      category_name: scanSessionEquipment.category_name || scanSessionEquipment.category?.name || '',
      quantity: 1,
    };

    const result = addToSession(sessionItem);
    if (result === 'added') {
      toast.success(`"${scanSessionEquipment.name}" добавлено в сессию`);
    } else if (result === 'incremented') {
      toast.success(`Количество "${scanSessionEquipment.name}" увеличено`);
    } else if (result === 'duplicate') {
      toast.warning(`"${scanSessionEquipment.name}" уже в сессии`);
    }
    setScanSessionEquipment(null);
  };

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchInput(e.target.value);
  };

  const handleCreate = async (data: EquipmentCreate) => {
    await createMutation.mutateAsync(data);
  };

  const handleUpdate = async (data: EquipmentCreate) => {
    if (editingEquipment) {
      await updateMutation.mutateAsync({ id: editingEquipment.id, data: { ...data, id: editingEquipment.id } });
    }
  };

  const handleDelete = async () => {
    if (deletingEquipment) {
      await deleteMutation.mutateAsync(deletingEquipment.id);
    }
  };

  const handleResetFilters = () => {
    setSearchInput('');
    setParams({ search: '', status: '', categoryId: null, page: 1 });
  };

  return (
    <div className="h-full flex flex-col space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-1">
        <div className="flex flex-1 items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-2 top-2 h-3 w-3 text-muted-foreground" />
            <Input
              type="search"
              name="search"
              aria-label="Поиск оборудования"
              placeholder="Поиск..."
              className="h-7 pl-7 text-xs"
              value={searchInput}
              onChange={handleSearchChange}
              maxLength={MAX_SEARCH_LENGTH}
              autoFocus
            />
          </div>

          <Select
            value={status || "all"}
            onValueChange={(val) => { setParams({ status: val === 'all' ? '' : val, page: 1 }); }}
          >
            <SelectTrigger className="w-[140px] h-7 text-xs">
              <SelectValue placeholder="Все статусы" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Все статусы</SelectItem>
              {Object.entries(equipmentStatusPresentation).map(([key, val]) => (
                <SelectItem key={key} value={key}>{val.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={categoryId ? String(categoryId) : "all"}
            onValueChange={(val) => { setParams({ categoryId: val === 'all' ? null : Number(val), page: 1 }); }}
          >
            <SelectTrigger className="w-[200px] h-7 text-xs">
              <SelectValue placeholder="Все категории" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Все категории</SelectItem>
              {flattenedCategories.map((cat) => (
                <SelectItem key={cat.id} value={String(cat.id)}>
                  <span style={{ paddingLeft: `${cat.depth * 1.5}rem` }}>
                    {cat.name}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Button size="sm" className="h-7 text-xs" onClick={() => setIsCreateOpen(true)}>
          <Plus className="mr-1 h-3 w-3" /> Добавить
        </Button>
      </div>

      <div className="border rounded-md flex-1 overflow-auto bg-card">
        <Table className="text-xs">
          <TableHeader>
            <TableRow className="h-8">
              <TableHead className="h-8 py-0">Название</TableHead>
              <TableHead className="h-8 py-0">Категория</TableHead>
              <TableHead className="h-8 py-0">Штрихкод / S/N</TableHead>
              <TableHead className="h-8 py-0">Статус</TableHead>
              <TableHead className="h-8 py-0 text-right">Действия</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {error ? (
              <TableRow>
                <TableCell colSpan={5} className="h-32">
                  <div className="flex flex-col items-center justify-center gap-2">
                    <p className="text-sm font-medium text-destructive-subtle-foreground">
                      Ошибка загрузки данных
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Проверьте поиск и фильтры или повторите запрос
                    </p>
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => refetch()}>
                        Повторить
                      </Button>
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={handleResetFilters}>
                        Сбросить фильтры
                      </Button>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            ) : isLoading ? (
               <TableRow>
                 <TableCell colSpan={5} className="h-24 text-center">Загрузка...</TableCell>
               </TableRow>
            ) : data?.items.map((item) => (
              <TableRow key={item.id} className="h-8 hover:bg-muted/50">
                <TableCell className="py-1 font-medium">
                  <div className="flex flex-col">
                    <Link to={`/equipment/${item.id}`} className="hover:underline text-foreground hover:text-primary transition-colors">
                      {item.name}
                    </Link>
                    {item.description && (
                      <span className="text-[0.625rem] text-muted-foreground truncate max-w-[300px]">{item.description}</span>
                    )}
                  </div>
                </TableCell>
                <TableCell className="py-1">
                  {item.category_name || item.category?.name || '-'}
                </TableCell>
                <TableCell className="py-1">
                   <div className="flex flex-col text-[0.625rem]">
                    <div className="flex items-center gap-1">
                      <QrCode className="h-3 w-3 text-muted-foreground" />
                      <span className="font-mono">{item.barcode}</span>
                    </div>
                    {item.serial_number && (
                      <span className="text-muted-foreground">SN: {item.serial_number}</span>
                    )}
                  </div>
                </TableCell>
                <TableCell className="py-1">
                  <RentalStatusBadge
                    rentalStatus={item.rental_status}
                    rentalStatusDisplay={item.rental_status_display}
                    activeProjects={item.active_projects}
                    equipmentStatus={item.status}
                  />
                </TableCell>
                <TableCell className="py-1 text-right">
                  <div className="flex justify-end gap-1">
                    <Button variant="ghost" size="icon" className="h-6 w-6 text-success hover:text-success/80" title="В сессию сканирования" onClick={() => handleAddToScanSession(item)}>
                      <ScanLine className="h-3 w-3" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => setEditingEquipment(item)}>
                      <Pencil className="h-3 w-3" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-6 w-6 text-destructive hover:text-destructive" onClick={() => setDeletingEquipment(item)}>
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {!isLoading && data?.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="h-24 text-center">
                  Оборудование не найдено
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {!error && (
        <PaginationControls
          currentPage={page}
          totalPages={data?.pages || 1}
          pageSize={size}
          totalItems={data?.total || 0}
          onPageChange={(p) => setParams({ page: p })}
          onPageSizeChange={(s) => setParams({ size: s, page: 1 })}
          disabled={isLoading}
        />
      )}

      {/* Dialogs */}
      <EquipmentFormDialog
        open={isCreateOpen}
        onOpenChange={setIsCreateOpen}
        categories={categories || []}
        onSubmit={handleCreate}
        isLoading={createMutation.isPending}
      />

      <EquipmentFormDialog
        open={!!editingEquipment}
        onOpenChange={(val) => !val && setEditingEquipment(null)}
        equipment={editingEquipment}
        categories={categories || []}
        onSubmit={handleUpdate}
        isLoading={updateMutation.isPending}
      />

      <EquipmentDeleteDialog
        open={!!deletingEquipment}
        onOpenChange={(val) => !val && setDeletingEquipment(null)}
        onConfirm={handleDelete}
        isLoading={deleteMutation.isPending}
      />

      <Dialog open={!!scanSessionEquipment} onOpenChange={(val) => !val && setScanSessionEquipment(null)}>
        <DialogContent className="sm:max-w-sm">
          <div className="flex flex-col items-center text-center gap-5 pt-4 pb-2">
            <p className="text-sm leading-relaxed">
              Добавить <strong>{scanSessionEquipment?.name}</strong>
              <br />
              в сессию <strong>{activeSession?.name}</strong>?
            </p>
            <div className="flex gap-3 w-full">
              <Button variant="outline" className="flex-1" onClick={() => setScanSessionEquipment(null)}>
                Отмена
              </Button>
              <Button className="flex-1" onClick={confirmAddToScanSession}>
                Добавить
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
