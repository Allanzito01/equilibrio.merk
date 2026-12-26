// Tema escolhido em Minha conta › Aparência, aplicado ANTES da 1ª pintura (sem piscar).
// Script clássico e bloqueante no <head> do index.html, servido pelo próprio site: a CSP
// continua script-src 'self' (sem inline nem hash). Mesma regra de src/lib/theme.ts, que
// reaplica ao carregar o app e acompanha as trocas. Mantenha os dois iguais.
(function () {
  var c = null;
  try {
    c = localStorage.getItem('eq.theme');
  } catch (e) {
    /* sem armazenamento: Automático */
  }
  if (c !== 'light' && c !== 'dark') c = null;
  var d = document.documentElement;
  var m = window.matchMedia;
  d.dataset.themeMode = c || 'auto';
  d.dataset.theme = c || (m && m('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
})();
