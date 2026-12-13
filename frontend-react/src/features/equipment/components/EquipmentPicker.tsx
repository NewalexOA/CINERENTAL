import { useQuery } from '@tanstack/react-query';
import { equipmentService } from '../../../services/equipment';
import { categoriesService } from '../../../services/categories';
import { EquipmentStatus, Equipment } from '../../../types/equipment';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '../../../components/ui/table';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../../../components/ui/select';
import { Search, QrCode, Plus, Check } from 'lucide-react';
import { useState, useMemo, useEffect } from 'react';
import { cn } from '../../../lib/utils';
import { flattenCategories } from '../../../utils/category-utils';
import { PaginationControls } from '../../../components/ui/pagination-controls';

interface EquipmentPickerProps {
  onAdd: (equipment: Equipment) => void;
  /** Equipment already staged in the cart: the row gets a check instead of «+». */
  inCartIds?: ReadonlySet<number>;
}

/**
 * Width from which a 33-character barcode fits its column on one line.
 * Below it the code truncates and keeps the full value in `title`, because the
 * name column needs the room more.
 */
const FULL_CODE_QUERY = '(min-width: 1024px)';

function useFullCodeColumn(): boolean {
  const getMatch = () =>
    typeof window === 'undefined' || typeof window.matchMedia !== 'function'
      ? true
      : window.matchMedia(FULL_CODE_QUERY).matches;

  const [isFull, setIsFull] = useState(getMatch);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mediaQuery = window.matchMedia(FULL_CODE_QUERY);
    const handleChange = (event: MediaQueryListEvent) => setIsFull(event.matches);
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  return isFull;
}

export function EquipmentPicker({ onAdd, inCartIds }: EquipmentPickerProps) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [search, setSearch] = useState('');
  const [status] = useState<EquipmentStatus | ''>(EquipmentStatus.AVAILABLE);
  const [categoryId, setCategoryId] = useState<number | ''>('');
  const fullCodeColumn = useFullCodeColumn();

  const { data: categories } = useQuery({
    queryKey: ['categories'],
    queryFn: categoriesService.getAll
  });

  const flattenedCategories = useMemo(() => categories ? flattenCategories(categories) : [], [categories]);

  const { data, isLoading, error } = useQuery({
    queryKey: ['equipment', page, size, search, status, categoryId],
    queryFn: () => equipmentService.getPaginated({
      page,
      size,
      query: search || undefined,
      status: status as EquipmentStatus || undefined,
      category_id: categoryId as number || undefined
    })
  });

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearch(e.target.value);
    setPage(1);
  };

  if (error) return <div className="p-4 text-center text-destructive">Ошибка загрузки</div>;

  return (
    <div className="flex flex-col h-full space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row" role="search" aria-label="Поиск по каталогу оборудования">
        <div className="relative min-w-0 flex-1">
          <Search aria-hidden="true" className="absolute left-2 top-2 h-3 w-3 text-muted-foreground" />
          <label htmlFor="equipment-catalog-search" className="sr-only">
            Поиск по названию и коду оборудования
          </label>
          <Input
            id="equipment-catalog-search"
            name="query"
            type="search"
            placeholder="Поиск..."
            className="h-7 pl-7 text-xs"
            value={search}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={handleSearchChange}
          />
        </div>

        <Select
          value={categoryId ? String(categoryId) : "all"}
          onValueChange={(val) => { setCategoryId(val === 'all' ? '' : Number(val)); setPage(1); }}
        >
          <SelectTrigger className="h-7 w-full text-xs sm:w-[170px]">
            <SelectValue placeholder="Категория" />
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

      <div
        className="border rounded-md flex-1 overflow-auto pr-2 [scrollbar-gutter:stable]"
        role="region"
        aria-label="Каталог оборудования"
        tabIndex={0}
      >
        {/*
          Fixed layout with an explicit code column: some barcodes are 30+
          characters long, and an auto layout made them stretch the table past
          the page, scrolling the names out of view. On a wide catalogue the
          column fits all 33 characters, so Sony barcodes that differ in the
          middle stay distinguishable; only narrow widths truncate and keep the
          full value in the tooltip.
        */}
        <Table className="table-fixed text-xs" aria-label="Каталог оборудования">
          <colgroup>
            <col />
            <col style={{ width: fullCodeColumn ? 248 : 176 }} />
            <col style={{ width: 48 }} />
          </colgroup>
          <TableHeader className="sticky top-0 z-10 bg-muted/60">
            <TableRow className="h-8">
              <TableHead scope="col" className="h-8 py-0">Название</TableHead>
              <TableHead scope="col" className="h-8 py-0">Код</TableHead>
              <TableHead scope="col" className="h-8 py-0 w-[48px]">
                <span className="sr-only">Действие</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
               <TableRow><TableCell colSpan={3} className="h-24 text-center">Загрузка...</TableCell></TableRow>
            ) : data?.items.map((item) => {
              const inCart = inCartIds?.has(item.id) ?? false;
              return (
              <TableRow key={item.id} className={cn('h-8', inCart && 'bg-success-subtle/50 hover:bg-success-subtle/70')}>
                <TableCell className="py-1 font-medium">
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate" title={item.name}>{item.name}</span>
                    <span className="truncate text-[0.625rem] text-muted-foreground" title={item.category_name ?? undefined}>
                      {item.category_name}
                    </span>
                  </div>
                </TableCell>
                <TableCell className="py-1">
                   <div className="flex min-w-0 items-center gap-1 text-[0.625rem]">
                      <QrCode aria-hidden="true" className="h-3 w-3 shrink-0 text-muted-foreground" />
                      <span
                        className={cn('font-mono', fullCodeColumn ? 'break-all' : 'truncate')}
                        title={item.barcode}
                      >
                        {item.barcode}
                      </span>
                   </div>
                </TableCell>
                <TableCell className="py-1 pr-3">
                  {inCart ? (
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-6 w-6 text-success disabled:opacity-100"
                      disabled
                      aria-label="Уже в корзине"
                      title="Уже в корзине"
                    >
                      <Check className="h-3 w-3" />
                    </Button>
                  ) : (
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-6 w-6"
                      aria-label={`Добавить в корзину: ${item.name}`}
                      onClick={() => onAdd(item)}
                    >
                      <Plus className="h-3 w-3" />
                    </Button>
                  )}
                </TableCell>
              </TableRow>
              );
            })}
            {!isLoading && data?.items.length === 0 && (
              <TableRow><TableCell colSpan={3} className="h-24 text-center">Нет данных</TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <PaginationControls
        currentPage={page}
        totalPages={data?.pages || 1}
        pageSize={size}
        totalItems={data?.total || 0}
        onPageChange={setPage}
        onPageSizeChange={(s) => { setSize(s); setPage(1); }}
        disabled={isLoading}
      />
    </div>
  );
}
