import { createContext, useContext } from 'react';

/** Resultado do "Verificar atualizações". */
export type CheckResult = 'update' | 'current' | 'unknown';

export interface UpdateControls {
  /** Procura SW novo (registration.update) e lê /version.json; se houver versão nova, abre o aviso. */
  checkNow: () => Promise<CheckResult>;
  /** "Recarregar o app": mesma limpeza do OK (envia a fila, limpa o Cache Storage) e recarrega. */
  reloadApp: () => Promise<void>;
}

/** null fora do UpdateProvider (testes de tela): os botões de atualização não aparecem. */
export const UpdateContext = createContext<UpdateControls | null>(null);

export const useUpdateControls = () => useContext(UpdateContext);
