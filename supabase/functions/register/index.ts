// Edge Function "register" — só o ponto de entrada; a lógica (testada no Node) está em _shared/.
import { serveDeno } from '../_shared/http.js';
import { register } from '../_shared/handlers/register.js';

serveDeno(register);
