import { useMemo, useState } from 'react';
import { PackageOpen, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { DataTableShell } from '../components/DataTableShell';
import { EmptyState } from '../components/EmptyState';
import { StatusBadge } from '../components/StatusBadge';
import { Toolbar } from '../components/Toolbar';
import { useDensity } from '../density/context';
import { demoEquipment } from './sample-data';
import { Section } from './Section';

const money = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  maximumFractionDigits: 0,
});

export function PatternsSection() {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const { density } = useDensity();

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();

    return demoEquipment.filter((item) => {
      const matchesSearch =
        query.length === 0 ||
        item.name.toLowerCase().includes(query) ||
        item.barcode.includes(query);
      const matchesStatus = status === 'all' || item.tone === status;

      return matchesSearch && matchesStatus;
    });
  }, [search, status]);

  const isEmpty = filtered.length === 0;

  return (
    <Section
      id="patterns"
      title="Паттерны"
      description="PageHeader, Toolbar и DataTableShell собирают типовой экран списка: заголовок, фильтры, таблица, состояния и пагинация."
    >
      <div className="space-y-4">
        <DataTableShell
          ariaLabel="Пример таблицы оборудования"
          isEmpty={isEmpty}
          empty={
            <EmptyState
              compact
              icon={PackageOpen}
              title="Ничего не найдено"
              description="Попробуйте изменить запрос или выбрать другой статус."
            />
          }
          toolbar={
            <Toolbar
              search={
                <search>
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      id="design-system-search"
                      name="design-system-search"
                      type="search"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      enterKeyHint="search"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="Поиск по названию или штрихкоду"
                      aria-label="Поиск оборудования"
                      className="pl-8"
                    />
                  </div>
                </search>
              }
              filters={
                <Select value={status} onValueChange={setStatus}>
                  <SelectTrigger className="w-[180px]" aria-label="Статус">
                    <SelectValue placeholder="Все статусы" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Все статусы</SelectItem>
                    <SelectItem value="success">Доступно</SelectItem>
                    <SelectItem value="info">В аренде</SelectItem>
                    <SelectItem value="warning">Обслуживание</SelectItem>
                    <SelectItem value="danger">Сломано</SelectItem>
                    <SelectItem value="neutral">Списано</SelectItem>
                  </SelectContent>
                </Select>
              }
              actions={
                <Button size="sm">
                  <Plus className="mr-2 h-4 w-4" />
                  Добавить
                </Button>
              }
            />
          }
          footer={
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground">
              <span>
                Найдено: {filtered.length} из {demoEquipment.length}
              </span>
              <span>Плотность: {density === 'compact' ? 'компактная' : 'обычная'}</span>
            </div>
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Оборудование</TableHead>
                <TableHead>Штрихкод</TableHead>
                <TableHead>Категория</TableHead>
                <TableHead>Статус</TableHead>
                <TableHead className="text-right">Стоимость замены</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="font-medium">{item.name}</TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">
                    {item.barcode}
                  </TableCell>
                  <TableCell>{item.category}</TableCell>
                  <TableCell>
                    <StatusBadge tone={item.tone} className="text-[0.6875rem]">
                      {item.status}
                    </StatusBadge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {money.format(item.replacementCost)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DataTableShell>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Состояние загрузки</h3>
            <DataTableShell isLoading skeletonRows={4} skeletonColumns={5} />
          </div>
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Состояние «нет данных»</h3>
            <DataTableShell
              isEmpty
              empty={
                <EmptyState
                  compact
                  icon={PackageOpen}
                  title="Таблица пуста"
                  description="Данные появятся после первого добавления или изменения фильтров."
                />
              }
            />
          </div>
        </div>
      </div>
    </Section>
  );
}
