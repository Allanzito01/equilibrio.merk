// Edge Function "login" — só o ponto de entrada; a lógica (testada no Node) está em _shared/.
import { serveDeno } from '../_shared/http.js';
import { login } from '../_shared/handlers/login.js';

serveDeno(login);
