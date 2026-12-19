// Edge Function "contact" — só o ponto de entrada; a lógica (testada no Node) está em _shared/.
import { serveDeno } from '../_shared/http.js';
import { contact } from '../_shared/handlers/contact.js';

serveDeno(contact);
