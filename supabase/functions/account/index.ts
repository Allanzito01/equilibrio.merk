// Edge Function "account" — só o ponto de entrada; a lógica (testada no Node) está em _shared/.
import { serveDeno } from '../_shared/http.js';
import { account } from '../_shared/handlers/account.js';

serveDeno(account);
