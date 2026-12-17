import type { StatusTone } from '../components/StatusBadge';

export interface DemoEquipment {
  id: number;
  name: string;
  barcode: string;
  category: string;
  status: string;
  tone: StatusTone;
  replacementCost: number;
}

export const demoEquipment: DemoEquipment[] = [
  {
    id: 1,
    name: 'ARRI Alexa Mini LF',
    barcode: '00000001247',
    category: 'Камеры',
    status: 'Доступно',
    tone: 'success',
    replacementCost: 4_800_000,
  },
  {
    id: 2,
    name: 'Zeiss Supreme Prime 35mm',
    barcode: '00000001248',
    category: 'Оптика',
    status: 'В аренде',
    tone: 'info',
    replacementCost: 1_250_000,
  },
  {
    id: 3,
    name: 'Aputure 600D Pro',
    barcode: '00000001249',
    category: 'Свет',
    status: 'Обслуживание',
    tone: 'warning',
    replacementCost: 320_000,
  },
  {
    id: 4,
    name: 'Sound Devices 833',
    barcode: '00000001250',
    category: 'Звук',
    status: 'Сломано',
    tone: 'danger',
    replacementCost: 780_000,
  },
  {
    id: 5,
    name: 'Sachtler Video 20',
    barcode: '00000001251',
    category: 'Штативы',
    status: 'Списано',
    tone: 'neutral',
    replacementCost: 210_000,
  },
];
