/** Versão do sistema (fonte única: "version" do package.json da raiz). */
export const APP_VERSION: string = __APP_VERSION__;

/** Formato exibido ao usuário: "V 0.1.0". */
export function formatVersion(version: string = APP_VERSION): string {
  return `V ${version}`;
}
