import { AlertTriangle, Boxes, Check, Loader2, PackageOpen, Plus, Truck, Wrench } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { EmptyState } from '../components/EmptyState';
import { FormField } from '../components/FormField';
import { CardSkeleton, TableSkeleton } from '../components/Skeleton';
import { StatCard } from '../components/StatCard';
import { StatusBadge } from '../components/StatusBadge';
import { Section } from './Section';

export function ComponentsSection() {
  return (
    <Section
      id="components"
      title="Компоненты"
      description="Состояния и варианты, из которых собираются экраны. Все компоненты лежат в src/design-system/components."
    >
      <div className="space-y-4">
        <div className="rounded-lg border bg-card p-4">
          <h3 className="mb-3 text-sm font-semibold">Кнопки</h3>
          <div className="flex flex-wrap items-center gap-2">
            <Button>Сохранить</Button>
            <Button variant="secondary">Отмена</Button>
            <Button variant="destructive">Удалить</Button>
            <Button variant="outline">Экспорт</Button>
            <Button variant="ghost">Настройки</Button>
            <Button variant="link">Подробнее</Button>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button size="sm">sm</Button>
            <Button>default</Button>
            <Button size="lg">lg</Button>
            <Button size="icon" aria-label="Добавить">
              <Plus className="h-4 w-4" />
            </Button>
            <Button disabled>Недоступно</Button>
            <Button disabled>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Сохранение
            </Button>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Высота кнопок и полей берётся из переменных плотности, поэтому переключатель «Обычная / Компактная» меняет все контролы сразу.
          </p>
        </div>

        <div className="rounded-lg border bg-card p-4">
          <h3 className="mb-3 text-sm font-semibold">Статусы</h3>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="success">Доступно</StatusBadge>
            <StatusBadge tone="info">В аренде</StatusBadge>
            <StatusBadge tone="warning">Обслуживание</StatusBadge>
            <StatusBadge tone="danger">Сломано</StatusBadge>
            <StatusBadge tone="neutral">Списано</StatusBadge>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <StatusBadge tone="success" icon={Check}>
              Проверено
            </StatusBadge>
            <StatusBadge tone="info" icon={Truck}>
              В пути
            </StatusBadge>
            <StatusBadge tone="danger" icon={AlertTriangle}>
              Требует внимания
            </StatusBadge>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Badge>default</Badge>
            <Badge variant="secondary">secondary</Badge>
            <Badge variant="destructive">destructive</Badge>
            <Badge variant="outline">outline</Badge>
            <Badge variant="success">success</Badge>
            <Badge variant="warning">warning</Badge>
            <Badge variant="info">info</Badge>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Смысл несёт текст статуса и его тон; точка и иконка — необязательные дополнения.
          </p>
        </div>

        <div className="rounded-lg border bg-card p-4">
          <h3 className="mb-3 text-sm font-semibold">Поля и валидация</h3>
          <div className="grid gap-4 md:grid-cols-2">
            <FormField
              label="Название"
              description="Отображается в каталоге и документах."
              required
            >
              <Input placeholder="ARRI Alexa Mini LF" />
            </FormField>
            <FormField
              label="Серийный номер"
              error="Серийный номер уже используется другой единицей"
              required
            >
              <Input defaultValue="SN-00124" />
            </FormField>
            <FormField label="Комментарий" description="Виден только сотрудникам.">
              <Textarea placeholder="Состояние, комплектация, особенности" />
            </FormField>
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <Checkbox id="ds-insured" />
                <Label htmlFor="ds-insured">Застраховано</Label>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ds-status">Статус</Label>
                <Select defaultValue="available">
                  <SelectTrigger id="ds-status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="available">Доступно</SelectItem>
                    <SelectItem value="rented">В аренде</SelectItem>
                    <SelectItem value="maintenance">Обслуживание</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            FormField связывает подпись, описание и ошибку через id и aria-describedby, а ошибку помечает aria-invalid.
          </p>
        </div>

        <div>
          <h3 className="mb-3 text-sm font-semibold">Показатели</h3>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Оборудование" value="1 248" hint="всего единиц" icon={Boxes} />
            <StatCard
              label="В аренде"
              value="316"
              trend={{ direction: 'up', label: '+12 за неделю' }}
              icon={Truck}
              tone="info"
            />
            <StatCard
              label="На обслуживании"
              value="24"
              trend={{ direction: 'down', label: '−3 за неделю' }}
              icon={Wrench}
              tone="warning"
            />
            <StatCard
              label="Требует внимания"
              value="7"
              hint="просроченные возвраты"
              icon={AlertTriangle}
              tone="danger"
            />
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-lg border bg-card p-4">
            <h3 className="mb-3 text-sm font-semibold">Пустое состояние</h3>
            <EmptyState
              icon={PackageOpen}
              title="Оборудование не найдено"
              description="Измените фильтры или добавьте первую единицу в каталог."
              action={
                <Button size="sm">
                  <Plus className="mr-2 h-4 w-4" />
                  Добавить
                </Button>
              }
            />
          </div>
          <div className="rounded-lg border bg-card p-4">
            <h3 className="mb-3 text-sm font-semibold">Загрузка</h3>
            <div className="space-y-3">
              <CardSkeleton />
              <TableSkeleton rows={3} columns={3} className="p-0" />
            </div>
          </div>
        </div>
      </div>
    </Section>
  );
}
