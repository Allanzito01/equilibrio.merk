/** Dados FICTÍCIOS só para a tela-exemplo de aprovação do visual. */

export interface SampleItem {
  id: string;
  name: string;
  quantity: number;
  unitCents: number;
  picked: boolean;
}

export interface SampleSublist {
  id: string;
  name: string;
  items: SampleItem[];
}

export const SAMPLE_LIMIT_CENTS = 30000;

export const SAMPLE_SUBLISTS: SampleSublist[] = [
  {
    id: 'limpeza',
    name: 'Limpeza',
    items: [
      { id: 'l1', name: 'Sabão líquido 3 L', quantity: 1, unitCents: 4290, picked: true },
      { id: 'l2', name: 'Amaciante 2 L', quantity: 2, unitCents: 1845, picked: true },
      { id: 'l3', name: 'Detergente 500 ml', quantity: 5, unitCents: 249, picked: false },
      { id: 'l4', name: 'Desinfetante 1 L', quantity: 2, unitCents: 990, picked: false },
      { id: 'l5', name: 'Papel higiênico (12 rolos)', quantity: 1, unitCents: 2490, picked: false },
      { id: 'l6', name: 'Esponja (4 un.)', quantity: 1, unitCents: 515, picked: false },
    ],
  },
  {
    id: 'padaria',
    name: 'Padaria',
    items: [
      { id: 'p1', name: 'Pão francês (1 kg)', quantity: 1, unitCents: 1790, picked: true },
      { id: 'p2', name: 'Pão de forma', quantity: 2, unitCents: 995, picked: false },
      { id: 'p3', name: 'Bolo de cenoura', quantity: 1, unitCents: 2490, picked: false },
      { id: 'p4', name: 'Presunto (500 g)', quantity: 1, unitCents: 1995, picked: false },
      { id: 'p5', name: 'Queijo muçarela (500 g)', quantity: 1, unitCents: 2225, picked: false },
    ],
  },
];

export const itemTotal = (item: SampleItem) => item.quantity * item.unitCents;
export const sublistTotal = (sublist: SampleSublist) => sublist.items.reduce((sum, i) => sum + itemTotal(i), 0);
export const listTotal = (sublists: SampleSublist[]) => sublists.reduce((sum, s) => sum + sublistTotal(s), 0);
